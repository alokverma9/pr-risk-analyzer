import { fetchStatus } from "../api";

export const Smoke = () => fetchStatus().ok;
