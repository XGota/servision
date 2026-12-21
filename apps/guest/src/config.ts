/** Backend base URL. The dev default is the demo backend; `vite build` refuses to run without `VITE_API_URL` (vite.config.ts). */
export const API_URL: string = import.meta.env.VITE_API_URL ?? "http://127.0.0.1:18080";
