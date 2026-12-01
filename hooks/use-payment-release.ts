import { supabase } from '@/lib/supabase';
import { notifyUser } from '@/lib/notifications';
import { getPaymentReleaseHours } from '@/hooks/use-platform-settings';
import type { PaymentReleaseRequest, PayoutStage } from '@/types/database';

export interface ReleaseEligibility {
  eligible: boolean;
  availableAt: Date;
}

// Pure given its inputs — the 72-hour (or admin-configured) window is read
// from completion_marked_at, never updated_at, so an unrelated row update
// can't shift it.
export function getReleaseEligibility(completionMarkedAt: string, releaseHours: number, now: Date = new Date()): ReleaseEligibility {
  const availableAt = new Date(new Date(completionMarkedAt).getTime() + releaseHours * 60 * 60 * 1000);
  return { eligible: now >= availableAt, availableAt };
}

// Stage defaults to 'final' for backward compatibility with the original
// single-stage call sites — pass the specific stage when checking an
// intermediate (halfway/near_completion) 72-hour review request instead.
export async function getActiveReleaseRequest(jobId: string, stage: PayoutStage = 'final'): Promise<PaymentReleaseRequest | null> {
  const { data } = await supabase
    .from('payment_release_requests')
    .select('*')
    .eq('job_id', jobId)
    .eq('stage', stage)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<PaymentReleaseRequest>();
  return data ?? null;
}

// Notifies every real admin (the `admins` table — not profiles.role, which
// the existing dispute-raise flow uses and which this plan deliberately
// doesn't repeat) that a release request needs review. Goes through the
// admin_user_ids() RPC rather than selecting from admins directly: that
// table is admin-read-only under RLS, so a direct select here (the caller
// is a tradie) always came back empty and this never actually notified
// anyone.
async function notifyAdmins(jobId: string, jobTitle: string, stage: PayoutStage): Promise<void> {
  const { data: adminIds } = await supabase.rpc('admin_user_ids');
  const stageLabel = stage === 'final' ? '' : ` (${stage.replace('_', ' ')} stage)`;
  const body = `A tradie has requested payment release for "${jobTitle}"${stageLabel} — the customer hasn't confirmed or disputed within the review window.`;
  await Promise.all(
    (adminIds ?? []).map((id: string) =>
      notifyUser({
        userId: id,
        type: 'payment_release_requested',
        title: 'Payment Release Requested',
        body,
        data: { job_id: jobId, stage },
      })
    )
  );
}

export async function requestPaymentRelease(jobId: string, tradieId: string, jobTitle: string, stage: PayoutStage = 'final'): Promise<void> {
  const { error } = await supabase.from('payment_release_requests').insert({ job_id: jobId, tradie_id: tradieId, stage });

  if (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new Error('A release request is already pending for this stage.');
    }
    throw error;
  }

  await notifyAdmins(jobId, jobTitle, stage);
}

export { getPaymentReleaseHours };
