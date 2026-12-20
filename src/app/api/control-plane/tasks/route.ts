import { NextResponse } from "next/server";
import { orchestrator } from "@/lib/control-plane";
import { attachM10RuntimeObserver } from "@/lib/m10/runtime-observer";

// Server-side read-only M10 observer: subscribes to run.completed/run.failed
// for evaluation/classification notes only. It never mutates task, agent, or
// run state and never triggers new work. Attach-once guarded.
attachM10RuntimeObserver();

export async function GET() {
  const tasks = orchestrator
    .getAllRuns()
    .map((r) => ({
      id: r.id,
      taskId: r.taskDefinitionId,
      agentInstanceId: r.agentInstanceId,
      state: r.state,
      attemptNumber: r.attemptNumber,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      durationMs: r.durationMs,
    }));
  return NextResponse.json(tasks);
}

export async function POST(request: Request) {
  const body = await request.json();
  const task = orchestrator.submitTask({
    projectId: body.projectId,
    title: body.title,
    description: body.description,
    priority: body.priority ?? "medium",
    input: body.input,
    maxRetries: body.maxRetries ?? 3,
    dependencies: body.dependencies ?? [],
  });
  return NextResponse.json(task, { status: 201 });
}
