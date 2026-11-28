import { add } from "@core/math";
import { pingB } from "./cycle-b";

export function pingA(): number {
  return add(1, pingB());
}
