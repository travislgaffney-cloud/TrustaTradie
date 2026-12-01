import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { Alert, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { JobStatusBadge } from '@/components/jobs/job-status-badge';
import { PaymentReleaseRequestPanel } from '@/components/jobs/payment-release-request';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { completeJob, useJob } from '@/hooks/use-jobs';
import { startJobConversation } from '@/hooks/use-messages';
import { getStage, tradieRequestStage, usePayoutStages } from '@/hooks/use-payout-stages';
import { useAuthStore } from '@/store/auth-store';

export default function TradieActiveJobScreen() {
  const { jobId } = useLocalSearchParams<{ jobId: string }>();
  const scheme = useColorScheme() ?? 'light';
  const colors = Colors[scheme];
  const { job, loading, refresh } = useJob(jobId);
  const { stages, refresh: refreshStages } = usePayoutStages(jobId);
  const { user } = useAuthStore();
  const [requesting, setRequesting] = useState(false);
  const [requestingStage, setRequestingStage] = useState(false);
  const [openingChat, setOpeningChat] = useState(false);

  const onPaymentStage = getStage(stages, 'on_payment');
  const halfwayStage = getStage(stages, 'halfway');
  const nearCompletionStage = getStage(stages, 'near_completion');

  const releasedSoFar = stages.filter((s) => s.status === 'released').reduce((sum, s) => sum + Number(s.percentage), 0);

  async function handleMessageCustomer() {
    if (!job || !user) return;
    setOpeningChat(true);
    try {
      const conversationId = await startJobConversation(job.customer_id, user.id, jobId);
      router.push(`/(tradie)/messages/${conversationId}`);
    } finally {
      setOpeningChat(false);
    }
  }

  async function handleRequestStage(stage: 'halfway' | 'near_completion') {
    setRequestingStage(true);
    try {
      await tradieRequestStage(jobId, stage);
      await refreshStages();
    } catch (err) {
      Alert.alert('Could not update job', err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setRequestingStage(false);
    }
  }

  async function handleRequestCompletion() {
    if (!user) return;
    setRequesting(true);
    try {
      await completeJob(jobId, user.id);
      await refresh();
      await refreshStages();
    } catch (err) {
      Alert.alert('Could not complete job', err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setRequesting(false);
    }
  }

  if (loading) return <LoadingSpinner full />;
  if (!job) return null;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={[styles.navBar, { borderBottomColor: colors.border }]}>
        <Pressable onPress={() => router.back()}>
          <Text style={[styles.back, { color: colors.tint }]}>← Back</Text>
        </Pressable>
        <Text style={[styles.navTitle, { color: colors.text }]}>Active Job</Text>
        <View style={{ width: 60 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.badges}>
          <JobStatusBadge status={job.status} />
        </View>

        <Text style={[styles.title, { color: colors.text }]}>{job.title}</Text>
        <Text style={[styles.desc, { color: colors.textSecondary }]}>{job.description}</Text>

        <Card style={styles.infoCard}>
          <Text style={[styles.infoRow, { color: colors.textSecondary }]}>📍 {job.address_text}</Text>
        </Card>

        {stages.length > 0 && (
          <Card style={styles.infoCard}>
            <Text style={[styles.infoRow, { color: colors.text, fontWeight: '700' }]}>
              💰 {releasedSoFar}% of payment released so far
            </Text>
          </Card>
        )}

        <Button variant="secondary" loading={openingChat} onPress={handleMessageCustomer}>
          💬 Message Customer
        </Button>

        {job.status === 'in_progress' && onPaymentStage?.status === 'released' && halfwayStage?.status === 'pending' && (
          <Button size="lg" loading={requestingStage} onPress={() => handleRequestStage('halfway')}>
            📍 Job Halfway
          </Button>
        )}

        {halfwayStage?.status === 'awaiting_customer' && (
          <View style={[styles.waitingBox, { backgroundColor: '#fffbeb', borderColor: '#fcd34d' }]}>
            <Text style={styles.waitingText}>⏳ Waiting for the customer to agree to release 25% for the halfway milestone.</Text>
          </View>
        )}
        {halfwayStage?.status === 'awaiting_customer' && user && (
          <PaymentReleaseRequestPanel
            jobId={jobId}
            jobTitle={job.title}
            tradieId={user.id}
            completionMarkedAt={halfwayStage.tradie_requested_at}
            stage="halfway"
          />
        )}

        {halfwayStage?.status === 'released' && nearCompletionStage?.status === 'pending' && (
          <Button size="lg" loading={requestingStage} onPress={() => handleRequestStage('near_completion')}>
            🏁 Job Nearing Completion
          </Button>
        )}

        {nearCompletionStage?.status === 'concern_raised' && (
          <View style={[styles.waitingBox, { backgroundColor: '#fef2f2', borderColor: '#fca5a5' }]}>
            <Text style={[styles.waitingText, { color: '#991b1b' }]}>
              The customer raised a concern: &quot;{nearCompletionStage.concern_note}&quot;. Chat with them to resolve it —
              they can release the 25% themselves once they&apos;re satisfied.
            </Text>
          </View>
        )}
        {nearCompletionStage?.status === 'awaiting_customer' && (
          <View style={[styles.waitingBox, { backgroundColor: '#fffbeb', borderColor: '#fcd34d' }]}>
            <Text style={styles.waitingText}>⏳ Waiting for the customer to confirm they&apos;re satisfied with progress.</Text>
          </View>
        )}
        {(nearCompletionStage?.status === 'awaiting_customer' || nearCompletionStage?.status === 'concern_raised') && user && (
          <PaymentReleaseRequestPanel
            jobId={jobId}
            jobTitle={job.title}
            tradieId={user.id}
            completionMarkedAt={nearCompletionStage.tradie_requested_at}
            stage="near_completion"
          />
        )}

        {job.status === 'in_progress' && nearCompletionStage?.status === 'released' && (
          <Button size="lg" loading={requesting} onPress={handleRequestCompletion}>
            🎉 Mark Job as Complete
          </Button>
        )}

        {job.status === 'pending_completion' && (
          <>
            <View style={[styles.waitingBox, { backgroundColor: '#fffbeb', borderColor: '#fcd34d' }]}>
              <Text style={styles.waitingText}>
                ⏳ Waiting for customer to confirm completion and release payment.
              </Text>
            </View>
            {user && (
              <PaymentReleaseRequestPanel
                jobId={jobId}
                jobTitle={job.title}
                tradieId={user.id}
                completionMarkedAt={job.completion_marked_at}
              />
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  navBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  back: { fontSize: 16 },
  navTitle: { fontSize: 17, fontWeight: '600' },
  scroll: { padding: 16, gap: 14 },
  badges: { flexDirection: 'row' },
  title: { fontSize: 22, fontWeight: '800' },
  desc: { fontSize: 15, lineHeight: 22 },
  infoCard: { gap: 8 },
  infoRow: { fontSize: 14 },
  waitingBox: { borderRadius: 12, borderWidth: 1, padding: 14 },
  waitingText: { fontSize: 13, color: '#92400e', lineHeight: 18 },
});
