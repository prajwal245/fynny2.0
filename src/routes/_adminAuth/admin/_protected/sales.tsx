import { createFileRoute } from "@tanstack/react-router";
import SalesPage from "@/pages/admin/control/SalesPage";

export const Route = createFileRoute("/_adminAuth/admin/_protected/sales")({
  component: SalesPage,
});
