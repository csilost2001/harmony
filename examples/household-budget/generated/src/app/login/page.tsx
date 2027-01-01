'use client';

import { useState, FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export default function LoginPage() {
  const router = useRouter();
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login_id: loginId, password }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.message || 'ログインに失敗しました');
        return;
      }

      const data = await res.json();
      localStorage.setItem('accessToken', data.accessToken);
      router.push('/');
    } catch {
      setError('サーバーに接続できませんでした');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex items-center justify-center min-h-screen bg-background">
      <div className="bg-surface rounded-large shadow-sm border border-border p-8 w-full max-w-sm">
        <h1 className="text-h1 font-bold text-text mb-6 text-center">家計簿アプリ</h1>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login_id" className="block text-body font-medium text-text mb-1">
              ログイン ID
            </label>
            <input
              id="login_id"
              type="text"
              value={loginId}
              onChange={(e) => setLoginId(e.target.value)}
              required
              className="w-full px-3 py-2 border border-border rounded-medium text-body focus:outline-none focus:ring-2 focus:ring-focus bg-surface text-text"
              placeholder="demo"
            />
          </div>
          <div>
            <label htmlFor="password" className="block text-body font-medium text-text mb-1">
              パスワード
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="w-full px-3 py-2 border border-border rounded-medium text-body focus:outline-none focus:ring-2 focus:ring-focus bg-surface text-text"
              placeholder="demo123"
            />
          </div>
          {error && (
            <p className="text-danger text-body">{error}</p>
          )}
          <button
            type="submit"
            disabled={loading}
            className="w-full py-2 px-4 bg-primary text-on-primary rounded-medium text-body font-medium pressable touch-target focus:outline-none focus:ring-2 focus:ring-focus disabled:opacity-50"
          >
            {loading ? 'ログイン中...' : 'ログイン'}
          </button>
        </form>
        <p className="text-small text-text-muted text-center mt-4">デモ: login_id=demo / password=demo123</p>
      </div>
    </div>
  );
}
