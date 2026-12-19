import { createFileRoute } from "@tanstack/react-router";
import TallyHealthPage from "@/pages/admin/control/TallyHealthPage";

export const Route = createFileRoute("/_adminAuth/admin/_protected/tally-health")({
  component: TallyHealthPage,
});
