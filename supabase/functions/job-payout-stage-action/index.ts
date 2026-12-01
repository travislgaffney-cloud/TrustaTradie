import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { beginStageDelivery, acceptStageDelivery } from '../_shared/tradesafe.ts';
import { checkRateLimit, rateLimitResponse, getClientIp } from '../_shared/rate-limit.ts';

const supabaseAdmin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
);

// Drives the 3 non-automatic stages of the staged (4x25%) payout release
// (on_payment releases automatically — see tradesafe-webhook):
//   - 'tradie_request' (stage: halfway | near_completion | final) — the
//     tradie's milestone button. Runs TradeSafe's start+complete on that
//     stage's allocation, moves it to 'awaiting_customer', notifies the
//     customer. For stage='final' this also folds in what completeJob()
//     used to do directly: jobs.status -> pending_completion,
//     transactions.status -> completed_by_provider.
//   - 'customer_release' (stage: halfway | near_completion | final) — the
//     customer's agree/satisfied/release button (or an admin, via the
//     72-hour review queue). Runs accept, moves the stage to 'released'.
//     For stage='final' this also finishes the job: transactions.status
//     -> released (via confirmed_by_customer first if the customer did it
//     themselves, straight to released if an admin override), jobs.status
//     -> completed, customer gets asked to rate.
//   - 'customer_concern' (stage: near_completion only) — blocks release,
//     no TradeSafe call, just records the concern and notifies the tradie.
//     The customer resolves it themselves later with a 'customer_release'
//     call once they're satisfied (no separate "resolved" step).
const STAGE_ORDER = ['on_payment', 'halfway', 'near_completion', 'final'] as const;
type Stage = (typeof STAGE_ORDER)[number];
type Action = 'tradie_request' | 'customer_release' | 'customer_concern';

function isValidStage(stage: unknown): stage is Stage {
  return typeof stage === 'string' && (STAGE_ORDER as readonly string[]).includes(stage);
}

async function notifyUser(userId: string, type: string, title: string, body: string, data?: Record<string, string>) {
  await supabaseAdmin.from('notifications').insert({ user_id: userId, type, title, body, data: data ?? null, is_read: false });
  const { data: profile } = await supabaseAdmin.from('profiles').select('push_token').eq('id', userId).single();
  if (!profile?.push_token) return;
  try {
    await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ to: profile.push_token, title, body, data: { ...data, type }, sound: 'default', priority: 'high', channelId: 'default' }),
    });
  } catch (e) {
    console.warn('[job-payout-stage-action] push failed silently:', e);
  }
}

Deno.serve(async (req) => {
  try {
    const ip = getClientIp(req);
    const ipLimit = await checkRateLimit(supabaseAdmin, `ip:${ip}:job-payout-stage-action`, { limit: 30, windowSeconds: 300 });
    if (!ipLimit.allowed) return rateLimitResponse(ipLimit.retryAfterSeconds);

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });

    const { data } = await supabaseAdmin.auth.getUser(authHeader.replace('Bearer ', ''));
    const caller = data.user;
    if (!caller) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });

    const userLimit = await checkRateLimit(supabaseAdmin, `user:${caller.id}:job-payout-stage-action`, { limit: 20, windowSeconds: 300 });
    if (!userLimit.allowed) return rateLimitResponse(userLimit.retryAfterSeconds);

    const { data: adminRow } = await supabaseAdmin.from('admins').select('user_id').eq('user_id', caller.id).maybeSingle();
    const isAdminCaller = !!adminRow;

    const { jobId, action, stage, note } = (await req.json()) as {
      jobId: string; action: Action; stage: Stage; note?: string;
    };

    if (!jobId || !isValidStage(stage)) {
      return new Response(JSON.stringify({ error: 'Missing or invalid jobId/stage' }), { status: 400 });
    }
    if (!['tradie_request', 'customer_release', 'customer_concern'].includes(action)) {
      return new Response(JSON.stringify({ error: 'Invalid action' }), { status: 400 });
    }
    if (stage === 'on_payment') {
      return new Response(JSON.stringify({ error: 'The on_payment stage releases automatically and cannot be triggered manually' }), { status: 400 });
    }
    if (action === 'customer_concern' && stage !== 'near_completion') {
      return new Response(JSON.stringify({ error: 'A concern can only be raised at the nearing-completion stage' }), { status: 400 });
    }
    if (action === 'customer_concern' && !note?.trim()) {
      return new Response(JSON.stringify({ error: 'A note is required to raise a concern' }), { status: 400 });
    }

    const { data: txn } = await supabaseAdmin
      .from('transactions')
      .select('id, customer_id, tradie_id, quoted_amount, commission_pct, status')
      .eq('job_id', jobId)
      .single();
    if (!txn) return new Response(JSON.stringify({ error: 'Transaction not found' }), { status: 404 });

    const isTradie = caller.id === txn.tradie_id;
    const isCustomer = caller.id === txn.customer_id;

    if (action === 'tradie_request' && !isTradie && !isAdminCaller) {
      return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
    }
    if ((action === 'customer_release' || action === 'customer_concern') && !isCustomer && !isAdminCaller) {
      return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
    }

    const { data: stageRow } = await supabaseAdmin
      .from('job_payout_stages')
      .select('id, status, tradesafe_allocation_id')
      .eq('job_id', jobId)
      .eq('stage', stage)
      .single();
    if (!stageRow) return new Response(JSON.stringify({ error: 'Payout stage not found for this job' }), { status: 404 });
    if (!stageRow.tradesafe_allocation_id) {
      return new Response(JSON.stringify({ error: 'This stage has no TradeSafe allocation yet' }), { status: 409 });
    }

    if (action === 'tradie_request') {
      if (stageRow.status !== 'pending') {
        return new Response(JSON.stringify({ error: `This stage is already ${stageRow.status}` }), { status: 409 });
      }
      // Enforce sequential order — can't jump ahead of an earlier stage
      // that hasn't released yet.
      const prevStage = STAGE_ORDER[STAGE_ORDER.indexOf(stage) - 1];
      const { data: prevRow } = await supabaseAdmin
        .from('job_payout_stages')
        .select('status')
        .eq('job_id', jobId)
        .eq('stage', prevStage)
        .single();
      if (!prevRow || prevRow.status !== 'released') {
        return new Response(JSON.stringify({ error: 'The previous payout stage has not been released yet' }), { status: 409 });
      }

      await beginStageDelivery(stageRow.tradesafe_allocation_id);

      const { data: claimed } = await supabaseAdmin
        .from('job_payout_stages')
        .update({ status: 'awaiting_customer', tradie_requested_at: new Date().toISOString() })
        .eq('id', stageRow.id)
        .eq('status', 'pending')
        .select('id');
      if (!claimed || claimed.length === 0) {
        return new Response(JSON.stringify({ error: 'This stage was already updated by another request' }), { status: 409 });
      }

      if (stage === 'final') {
        await supabaseAdmin.from('jobs').update({ status: 'pending_completion', completion_marked_at: new Date().toISOString() }).eq('id', jobId);
        await supabaseAdmin.from('transactions').update({ status: 'completed_by_provider' }).eq('id', txn.id);
      }

      const stageLabel = stage === 'halfway' ? 'halfway' : stage === 'near_completion' ? 'nearing completion' : 'complete';
      await notifyUser(
        txn.customer_id,
        'payout_stage_requested',
        stage === 'final' ? 'Job Marked Complete' : `Job Marked ${stageLabel[0].toUpperCase()}${stageLabel.slice(1)}`,
        stage === 'near_completion'
          ? 'Your tradie says the job is nearing completion. Review their progress — agree to release 25%, or raise a concern.'
          : stage === 'final'
          ? 'Your tradie has marked the job complete. Review the work and release the remaining payment.'
          : 'Your tradie says the job has reached the halfway point. Agree to release 25% of the payment.',
        { job_id: jobId, stage }
      );

      return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    if (action === 'customer_concern') {
      if (stageRow.status !== 'awaiting_customer') {
        return new Response(JSON.stringify({ error: `This stage is ${stageRow.status}, not awaiting your response` }), { status: 409 });
      }
      await supabaseAdmin
        .from('job_payout_stages')
        .update({ status: 'concern_raised', concern_note: note!.trim(), customer_responded_at: new Date().toISOString() })
        .eq('id', stageRow.id);

      await notifyUser(
        txn.tradie_id,
        'payout_stage_concern_raised',
        'Customer Raised a Concern',
        `The customer has a concern about the job: "${note!.trim()}". Chat with them to resolve it.`,
        { job_id: jobId, stage }
      );
      return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    // customer_release
    if (!['awaiting_customer', 'concern_raised'].includes(stageRow.status)) {
      return new Response(JSON.stringify({ error: `This stage is ${stageRow.status}, not awaiting release` }), { status: 409 });
    }

    await acceptStageDelivery(stageRow.tradesafe_allocation_id);

    await supabaseAdmin
      .from('job_payout_stages')
      .update({ status: 'released', released_at: new Date().toISOString(), customer_responded_at: new Date().toISOString() })
      .eq('id', stageRow.id);

    if (stage === 'final') {
      if (isCustomer) {
        await supabaseAdmin.from('transactions').update({ status: 'confirmed_by_customer' }).eq('id', txn.id);
      }
      await supabaseAdmin
        .from('transactions')
        .update(isAdminCaller
          ? { status: 'released', released_by_admin_id: caller.id, released_by_admin_at: new Date().toISOString() }
          : { status: 'released' }
        )
        .eq('id', txn.id);
      await supabaseAdmin.from('jobs').update({ status: 'completed' }).eq('id', jobId);
      await notifyUser(txn.customer_id, 'job_completed', '⭐ Rate your tradie', 'How did the job go? Leave a review for your tradie.', { job_id: jobId });
    }

    const payout = Number(txn.quoted_amount) * 0.25 * (1 - Number(txn.commission_pct));
    await notifyUser(
      txn.tradie_id,
      'payout_stage_released',
      '25% Released',
      `R${payout.toFixed(2)} has been released to you${stage === 'final' ? ' — the job is now complete' : ''}.`,
      { job_id: jobId, stage }
    );

    return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
  } catch (err) {
    console.error('job-payout-stage-action error:', err);
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Unknown error' }), { status: 500 });
  }
});
