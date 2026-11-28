import { pingA } from "./cycle-a";

export function pingB(): number {
  return typeof pingA === "function" ? 2 : 0;
}
