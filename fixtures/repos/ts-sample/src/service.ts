import { add } from "@core/math";
import { pingA } from "./core/cycle-a";

export function compute(): number {
  return add(pingA(), 1);
}
