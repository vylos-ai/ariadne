import { createFileRoute } from "@tanstack/react-router"

import { GraphView } from "@/components/Graph/GraphView"

export const Route = createFileRoute("/_layout/graph")({
  component: Graph,
  head: () => ({
    meta: [
      {
        title: "Graph - Vylos",
      },
    ],
  }),
})

function Graph() {
  return <GraphView />
}
