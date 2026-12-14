import { redirect } from "next/navigation";

export default async function AgentIndex({ params }: { params: Promise<{ slug: string; agent: string }> }) {
  const { slug, agent } = await params;
  redirect(`/org/${slug}/agents/${agent}/runs`);
}
