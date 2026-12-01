// 配布 image の HEALTHCHECK が呼ぶ (Dockerfile)。/health に応答があれば 0、なければ 1。
// image に curl / wget を足さずに済むよう、node で書く。/health は接続トークンなしで見える (docs/spec/server-security.md) が、将来 /health を守る設定にしても動くよう、トークンがあれば付ける。
const port = process.env.DESIGNER_MCP_PORT || "5179";
const token = process.env.HARMONY_AUTH_TOKEN;
const timer = setTimeout(() => process.exit(1), 4000);
try {
  const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  clearTimeout(timer);
  process.exit(res.ok ? 0 : 1);
} catch {
  process.exit(1);
}
