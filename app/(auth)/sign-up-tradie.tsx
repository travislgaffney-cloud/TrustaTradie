import { zodResolver } from '@hookform/resolvers/zod';
import { router } from 'expo-router';
import React, { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import {
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { z } from 'zod';
import { TermsConsent } from '@/components/auth/terms-consent';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { KeyboardAvoidingView } from '@/components/ui/keyboard-avoiding-view';
import { StepIndicator } from '@/components/ui/step-indicator';
import { TradeIcon } from '@/components/ui/trade-icon';
import { Brand, Colors } from '@/constants/theme';
import { TRADE_CATEGORIES, type TradeCategory } from '@/constants/trade-categories';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { supabase } from '@/lib/supabase';

const schema = z
  .object({
    fullName: z.string().min(2, 'Enter your full name'),
    email: z.string().email('Enter a valid email'),
    phone: z.string().min(10, 'Enter a valid phone number'),
    cipcNumber: z.string().optional(),
    password: z.string().min(8, 'Password must be at least 8 characters'),
    confirmPassword: z.string(),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

type FormData = z.infer<typeof schema>;

export default function SignUpTradieScreen() {
  const scheme = useColorScheme() ?? 'light';
  const colors = Colors[scheme];
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<TradeCategory[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [agreedError, setAgreedError] = useState<string | null>(null);

  const { control, handleSubmit, formState: { errors } } = useForm<FormData>({
    resolver: zodResolver(schema),
  });

  function toggleCategory(cat: TradeCategory) {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  }

  async function onSubmit(data: FormData) {
    if (selectedCategories.length === 0) {
      setError('Select at least one trade category');
      return;
    }
    if (!agreed) {
      setAgreedError('You must agree to the Terms of Service and Privacy Policy to continue.');
      return;
    }
    setAgreedError(null);
    setLoading(true);
    setError(null);

    const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
      email: data.email,
      password: data.password,
      options: {
        emailRedirectTo: 'trustatradie://',
        data: {
          full_name: data.fullName,
          phone: data.phone,
          role: 'tradie',
          cipc_number: data.cipcNumber ?? null,
          categories: selectedCategories,
        },
      },
    });

    if (signUpError) {
      setError(signUpError.message);
      setLoading(false);
      return;
    }

    if (!signUpData.session) {
      router.replace(`/(auth)/confirm-email?email=${encodeURIComponent(data.email)}`);
    } else {
      router.push('/(auth)/sign-up-location');
    }
    setLoading(false);
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <Pressable onPress={() => router.back()} style={styles.back}>
            <Text style={[styles.backText, { color: colors.tint }]}>← Back</Text>
          </Pressable>

          <StepIndicator steps={3} current={1} />

          <Text style={[styles.title, { color: colors.text }]}>Tradie details</Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            Set up your tradie profile
          </Text>

          <Text style={[styles.sectionLabel, { color: colors.text }]}>
            Your trade(s) — select all that apply
          </Text>
          <View style={styles.categories}>
            {TRADE_CATEGORIES.map((cat) => {
              const isSelected = selectedCategories.includes(cat.value);
              return (
                <Pressable
                  key={cat.value}
                  onPress={() => toggleCategory(cat.value)}
                  style={[
                    styles.categoryChip,
                    { borderColor: isSelected ? Brand.primary : colors.border, backgroundColor: isSelected ? Brand.primaryLight : colors.surface },
                  ]}
                >
                  <TradeIcon category={cat.value} size={32} />
                  <Text style={[styles.catLabel, { color: isSelected ? Brand.primaryDark : colors.text }]}>
                    {cat.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.form}>
            <Controller control={control} name="fullName" render={({ field }) => (
              <Input label="Full name" error={errors.fullName?.message} onChangeText={field.onChange} value={field.value} />
            )} />
            <Controller control={control} name="email" render={({ field }) => (
              <Input label="Email address" keyboardType="email-address" autoCapitalize="none" error={errors.email?.message} onChangeText={field.onChange} value={field.value} />
            )} />
            <Controller control={control} name="phone" render={({ field }) => (
              <Input label="Phone number" keyboardType="phone-pad" error={errors.phone?.message} onChangeText={field.onChange} value={field.value} placeholder="+27 82 000 0000" />
            )} />
            <Controller control={control} name="cipcNumber" render={({ field }) => (
              <Input label="CIPC Registration number (optional)" error={errors.cipcNumber?.message} onChangeText={field.onChange} value={field.value} hint="If you have a registered business" />
            )} />
            <Controller control={control} name="password" render={({ field }) => (
              <Input label="Password" secureTextEntry error={errors.password?.message} onChangeText={field.onChange} value={field.value} />
            )} />
            <Controller control={control} name="confirmPassword" render={({ field }) => (
              <Input label="Confirm password" secureTextEntry error={errors.confirmPassword?.message} onChangeText={field.onChange} value={field.value} />
            )} />

            <View style={styles.payoutNotice}>
              <Text style={styles.payoutNoticeTitle}>💰 How you get paid</Text>
              <Text style={styles.payoutNoticeBody}>
                There&apos;s no deposit — the full quoted amount is held securely in escrow.
                You&apos;re paid out your portion (minus TrustaTradie&apos;s commission) in 4
                stages of 25% as the job progresses: once the customer pays, at the halfway
                mark, when you mark it nearing completion, and once it&apos;s finished.
              </Text>
            </View>

            <View style={styles.verifyNotice}>
              <Text style={styles.verifyNoticeTitle}>✓ Want the Verified badge?</Text>
              <Text style={styles.verifyNoticeBody}>
                After signing up, you can apply to get verified for a once-off R99 fee — we
                automatically check your ID number, CIPC registration, and bank account.
                Verified tradies get a trust badge on their profile and appear first in search
                results — ahead of unverified tradies.
              </Text>
            </View>

            <TermsConsent checked={agreed} onToggle={setAgreed} textColor={colors.textSecondary} error={agreedError ?? undefined} />

            {error && (
              <View style={[styles.errorBox, { backgroundColor: '#fee2e2' }]}>
                <Text style={{ color: '#991b1b' }}>{error}</Text>
              </View>
            )}

            <Button size="lg" loading={loading} onPress={handleSubmit(onSubmit)}>
              Continue
            </Button>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 24, flexGrow: 1, gap: 12 },
  back: { marginBottom: 8 },
  backText: { fontSize: 16 },
  title: { fontSize: 26, fontWeight: '800', marginTop: 8 },
  subtitle: { fontSize: 15, lineHeight: 22 },
  sectionLabel: { fontSize: 14, fontWeight: '600', marginTop: 8 },
  categories: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  categoryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1.5,
  },
  catIcon: { fontSize: 18 },
  catLabel: { fontSize: 14, fontWeight: '500' },
  form: { gap: 14 },
  payoutNotice: { backgroundColor: '#dbeafe', borderRadius: 10, padding: 14, gap: 4 },
  payoutNoticeTitle: { fontSize: 14, fontWeight: '700', color: '#1e40af' },
  payoutNoticeBody: { fontSize: 13, lineHeight: 19, color: '#1e40af' },
  verifyNotice: { backgroundColor: '#dcfce7', borderRadius: 10, padding: 14, gap: 4 },
  verifyNoticeTitle: { fontSize: 14, fontWeight: '700', color: '#166534' },
  verifyNoticeBody: { fontSize: 13, lineHeight: 19, color: '#166534' },
  errorBox: { borderRadius: 8, padding: 12 },
});
