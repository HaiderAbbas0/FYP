export function getApiBase(): string {
  const envBase =
    (import.meta.env.VITE_API_BASE_URL as string | undefined) ??
    (import.meta.env.VITE_API_BASE as string | undefined);
  if (envBase !== undefined) return envBase.replace(/\/+$/, "");
  if (typeof window !== "undefined") {
    const host = window.location.hostname === "127.0.0.1" ? "127.0.0.1" : "localhost";
    return `${window.location.protocol}//${host}:8099`;
  }
  return "http://localhost:8099";
}
