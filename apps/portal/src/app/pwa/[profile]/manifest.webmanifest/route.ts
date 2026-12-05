import { createDashboardManifest, getDashboardProfile, listDashboardProfiles } from "@/lib/personal-dashboard/registry";

interface RouteContext {
  params: { profile: string };
}

export function generateStaticParams() {
  return listDashboardProfiles().map((profile) => ({ profile: profile.id }));
}

export function GET(_request: Request, { params }: RouteContext): Response {
  const profile = getDashboardProfile(params.profile);
  if (!profile) {
    return Response.json({ ok: false, error: { code: "NOT_FOUND", message: "专属工作台不存在" } }, { status: 404 });
  }
  return new Response(JSON.stringify(createDashboardManifest(profile)), {
    status: 200,
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
