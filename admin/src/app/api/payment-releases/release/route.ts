import { supabase } from "@/lib/supabase";
import { NextResponse } from "next/server";
import { getCurrentAdmin, getCurrentAdminAccessToken } from "@/lib/supabase-server";
import { logAdminAction } from "@/lib/audit";

// Reuses job-payout-stage-action (the one place that calls TradeSafe's
// allocation mutations for the staged payout model) rather than duplicating
// its release logic here — this route just authorizes the admin, finds
// which stage the request is for, and delegates. That function already
// knows how to release any of the 3 non-automatic stages (halfway,
// near_completion, final) and handles final's extra side effects
// (transactions.status -> released, jobs.status -> completed) internally
// when it sees an admin caller instead of the customer themselves.
export async function POST(req: Request) {
  const currentAdmin = await getCurrentAdmin();
  if (!currentAdmin) {
    return NextResponse.json({ error: "No admin session found" }, { status: 401 });
  }

  const { requestId } = await req.json();
  if (!requestId) return NextResponse.json({ error: "Missing requestId" }, { status: 400 });

  const { data: request } = await supabase
    .from("payment_release_requests")
    .select("id, job_id, tradie_id, stage, status")
    .eq("id", requestId)
    .single();
  if (!request) return NextResponse.json({ error: "Request not found" }, { status: 404 });
  if (request.status !== "pending") {
    return NextResponse.json({ error: `This request is already ${request.status}, not pending` }, { status: 409 });
  }

  const { data: job } = await supabase.from("jobs").select("id, title").eq("id", request.job_id).single();
  if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

  const adminToken = await getCurrentAdminAccessToken();
  const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/job-payout-stage-action`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ jobId: job.id, action: "customer_release", stage: request.stage }),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    return NextResponse.json({ error: errBody.error ?? "Could not release this stage" }, { status: 502 });
  }

  const releasedAt = new Date().toISOString();
  await supabase
    .from("payment_release_requests")
    .update({ status: "released", reviewed_by: currentAdmin.id, reviewed_at: releasedAt })
    .eq("id", requestId);

  await logAdminAction({
    adminId: currentAdmin.id,
    action: "payment_release.release",
    targetTable: "payment_release_requests",
    targetId: requestId,
    details: { jobId: job.id, stage: request.stage },
  });

  return NextResponse.json({ success: true });
}
