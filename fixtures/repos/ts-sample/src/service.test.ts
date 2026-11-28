import { compute } from "./service";

export function testCompute(): boolean {
  return compute() > 0;
}
