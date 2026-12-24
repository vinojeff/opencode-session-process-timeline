import { Rpc } from "@opencode/plugin"

export const TimelineRpc = Rpc.define({
  id: "session-process-timeline",
  methods: {
    turns: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { turns: { type: "array" } },
        required: ["turns"],
      },
    },
  },
  events: {},
})
