import { useCallback, useEffect, useState } from 'react';
import { extractFunctionErrorMessage } from '@/lib/edge-function-error';
import { supabase } from '@/lib/supabase';
import { useRefreshOnFocus } from '@/hooks/use-refresh-on-focus';
import type { JobPayoutStage, PayoutStage } from '@/types/database';

export function usePayoutStages(jobId: string | undefined) {
  const [stages, setStages] = useState<JobPayoutStage[]>([]);
  const [loading, setLoading] = useState(true);

  const fetch = useCallback(async () => {
    if (!jobId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const { data } = await supabase
      .from('job_payout_stages')
      .select('*')
      .eq('job_id', jobId)
      .order('created_at', { ascending: true });
    setStages((data as JobPayoutStage[]) ?? []);
    setLoading(false);
  }, [jobId]);

  useEffect(() => {
    fetch();
  }, [fetch]);

  useRefreshOnFocus(fetch);

  return { stages, loading, refresh: fetch };
}

export function getStage(stages: JobPayoutStage[], stage: PayoutStage): JobPayoutStage | undefined {
  return stages.find((s) => s.stage === stage);
}

async function callStageAction(body: Record<string, unknown>): Promise<void> {
  const { data, error } = await supabase.functions.invoke('job-payout-stage-action', { body });
  if (error || data?.error) {
    throw new Error(await extractFunctionErrorMessage(error, data?.error ?? 'Could not complete this action'));
  }
}

// Tradie taps "Job Halfway" or "Nearing Completion".
export async function tradieRequestStage(jobId: string, stage: Exclude<PayoutStage, 'on_payment'>): Promise<void> {
  await callStageAction({ jobId, action: 'tradie_request', stage });
}

// Customer agrees / is satisfied / releases the final payment.
export async function customerReleaseStage(jobId: string, stage: Exclude<PayoutStage, 'on_payment'>): Promise<void> {
  await callStageAction({ jobId, action: 'customer_release', stage });
}

// Customer raises a concern at the nearing-completion stage instead of
// releasing — resolved later with customerReleaseStage once they're happy.
export async function customerRaiseConcern(jobId: string, note: string): Promise<void> {
  await callStageAction({ jobId, action: 'customer_concern', stage: 'near_completion', note });
}

export const STAGE_LABELS: Record<PayoutStage, string> = {
  on_payment: 'On payment',
  halfway: 'Halfway',
  near_completion: 'Nearing completion',
  final: 'Final',
};
