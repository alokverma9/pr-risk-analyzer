import { z } from "zod";
import { compute } from "./service";

export const schema = z.number();
export const result = compute();
