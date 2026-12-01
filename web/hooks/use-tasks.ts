import { useEffect, useMemo, useRef } from "react";
import type { TaskView } from "../../server/types.ts";
import { buildTasks } from "../../server/tasks.ts";
import { useWaggle } from "@/lib/store";

// Tasks are derived from agents, missions and the incident on the client, so
// they update with every agent event, not only on full state pushes.
export function useTasks(): TaskView[] {
  const agents = useWaggle((s) => s.agents);
  const missions = useWaggle((s) => s.missions);
  const incident = useWaggle((s) => s.incident);
  return useMemo(() => buildTasks(agents, missions, incident), [agents, missions, incident]);
}

export function useSelectedTask(): TaskView | null {
  const tasks = useTasks();
  const id = useWaggle((s) => s.selectedTaskId);
  return tasks.find((t) => t.id === id) ?? null;
}

// When new work we just sent turns into a task, open it.
export function useAutoSelectNewTasks(tasks: TaskView[]): void {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const { lastSentAt, selectTask } = useWaggle.getState();
    if (seen.current) {
      // Our own new work, or an incident the watcher declared on its own.
      const fresh = tasks.find((t) => !seen.current!.has(t.id) && (t.kind === "incident" || (Date.now() - lastSentAt < 30_000 && t.createdAt >= lastSentAt - 2000)));
      if (fresh) selectTask(fresh.id);
    }
    seen.current = new Set(tasks.map((t) => t.id));
  }, [tasks]);
}
