// Runs the pipeline off the main thread so the page stays responsive.

import { processImage } from "./pipeline/process";
import type { WorkerRequest, WorkerResponse } from "./pipeline/types";

const post = (msg: WorkerResponse, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  if (req.type !== "process") return;
  try {
    const result = processImage(req.image, req.settings, req.name, (fraction, text) => post({ type: "progress", fraction, text }));
    const transfer: Transferable[] = [result.L.buffer, result.saliency.buffer];
    if (result.objects) transfer.push(result.objects.buffer);
    for (const o of result.outlines) for (const l of o.loops) transfer.push(l.buffer);
    for (const l of result.lineStrokes) transfer.push(l.buffer);
    for (const l of [...result.lineShapes, ...result.solidShapes, ...result.holeShapes.flatMap((o) => o.loops)]) transfer.push(l.buffer);
    post({ type: "done", result }, transfer);
  } catch (e) {
    post({ type: "error", message: e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e) });
  }
};
