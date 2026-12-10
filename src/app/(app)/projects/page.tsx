import Link from "next/link";
import { requireUserId } from "@/lib/user";
import { listProjects } from "@/domain/projects/service";
import { getAgentConsole, getLatestRun } from "@/execution-plane/legacy/runs";
import type { ProjectAgentResult } from "@/execution-plane/legacy/project-agent";
import { ProjectAgentPanel } from "@/components/projects/project-agent-panel";
import { NewProjectDialog } from "@/components/projects/new-project-dialog";
import { ExcludeToggle } from "@/components/shared/exclude-toggle";
import { setProjectExcludedAction } from "@/app/(app)/projects/actions";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const metadata = { title: "Projects" };

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline"> = {
  idea: "outline",
  planning: "secondary",
  building: "default",
  paused: "outline",
  completed: "secondary",
};

export default async function ProjectsPage() {
  const userId = await requireUserId();
  const [projects, run, agentConsole] = await Promise.all([
    listProjects(userId, { includeExcluded: true }),
    getLatestRun(userId, "project"),
    getAgentConsole(userId, "project"),
  ]);
  const result = (run?.result ?? null) as ProjectAgentResult | null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Turn learning into shipped features. A done feature with linked
            skills becomes IMPLEMENTED-level proof.
          </p>
        </div>
        <NewProjectDialog />
      </div>

      <ProjectAgentPanel
        result={result}
        status={run?.status}
        userId={userId}
        agentConsole={agentConsole}
      />

      <div className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold text-muted-foreground">
          Your projects ({projects.length})
        </h2>
        {projects.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-sm text-muted-foreground">
              No projects yet. Create one, or run the Project Agent for ideas.
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {projects.map((p) => (
              <div
                key={p.id}
                className={cn(
                  "rounded-lg border p-4",
                  p.excludedAt && "bg-muted/30",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <Link
                    href={`/projects/${p.slug}`}
                    className={cn(
                      "font-medium hover:underline",
                      p.excludedAt && "text-muted-foreground line-through",
                    )}
                  >
                    {p.name}
                  </Link>
                  <Badge variant={STATUS_VARIANT[p.status] ?? "outline"}>
                    {p.status}
                  </Badge>
                </div>
                {p.description && (
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                    {p.description}
                  </p>
                )}
                <div className="mt-2 flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    {p.featuresDone}/{p.featuresTotal} features done ·{" "}
                    {p.skillsCount} skill{p.skillsCount === 1 ? "" : "s"} linked
                  </p>
                  <ExcludeToggle
                    excluded={!!p.excludedAt}
                    action={setProjectExcludedAction}
                    actionArgs={{ id: p.id, slug: p.slug }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
