'use client';

import { useEffect, useState, FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '../../../lib/api';

interface Account {
  id: number;
  name: string;
}

interface Category {
  id: number;
  name: string;
  category_type: string;
  color: string;
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

export default function TransactionNewPage() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // form state
  const [occurredOn, setOccurredOn] = useState(todayStr());
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [memo, setMemo] = useState('');

  useEffect(() => {
    const token = localStorage.getItem('accessToken');
    if (!token) {
      router.replace('/login');
      return;
    }
    Promise.all([
      apiFetch<Account[]>('/api/accounts'),
      apiFetch<Category[]>('/api/categories'),
    ])
      .then(([accs, cats]) => {
        setAccounts(accs);
        setCategories(cats);
        if (accs.length > 0) setAccountId(String(accs[0].id));
        if (cats.length > 0) setCategoryId(String(cats[0].id));
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [router]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await apiFetch('/api/transactions', {
        method: 'POST',
        body: JSON.stringify({
          occurredOn,
          accountId: Number(accountId),
          categoryId: Number(categoryId),
          amount: Number(amount),
          memo: memo || null,
        }),
      });
      router.push('/transactions');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '登録に失敗しました');
    } finally {
      setSubmitting(false);
    }
  }


  return (
    <main className="min-h-screen bg-background p-md sm:p-6">
      <div className="max-w-lg mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <button
            onClick={() => router.back()}
            className="text-body text-text-muted hover:text-text"
          >
            ← 戻る
          </button>
          <h1 className="text-h1 font-bold text-text">取引入力</h1>
        </div>

        <div className="bg-surface rounded-large shadow-sm border border-border p-md sm:p-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* 取引日 */}
            <div>
              <label htmlFor="occurredOn" className="block text-body font-medium text-text mb-1">
                取引日 <span className="text-danger">*</span>
              </label>
              <input
                id="occurredOn"
                type="date"
                value={occurredOn}
                onChange={(e) => setOccurredOn(e.target.value)}
                required
                className="w-full px-3 py-2 min-h-touch border border-border rounded-medium text-body focus:outline-none focus:ring-2 focus:ring-focus bg-surface text-text"
              />
            </div>

            {/* 口座 */}
            <div>
              <label htmlFor="accountId" className="block text-body font-medium text-text mb-1">
                口座 <span className="text-danger">*</span>
              </label>
              <select
                id="accountId"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                required
                className="w-full px-3 py-2 min-h-touch border border-border rounded-medium text-body focus:outline-none focus:ring-2 focus:ring-focus bg-surface text-text"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>
            </div>

            {/* カテゴリ */}
            <div>
              <label htmlFor="categoryId" className="block text-body font-medium text-text mb-1">
                カテゴリ <span className="text-danger">*</span>
              </label>
              {loading ? (
                // 部品 categoryId の読み込み中: 回る印 + 「分類を読み込んでいます」(設計の loading: spinner / loadingText)
                <div className="flex items-center gap-sm min-h-touch px-3 border border-border rounded-medium" role="status" aria-live="polite">
                  <span className="w-4 h-4 rounded-full border-2 border-border border-t-primary animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  <span className="text-text-muted text-small">分類を読み込んでいます</span>
                </div>
              ) : (
                <select
                  id="categoryId"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  required
                  className="w-full px-3 py-2 min-h-touch border border-border rounded-medium text-body focus:outline-none focus:ring-2 focus:ring-focus bg-surface text-text"
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name} ({cat.category_type === 'income' ? '収入' : '支出'})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* 金額 */}
            <div>
              <label htmlFor="amount" className="block text-body font-medium text-text mb-1">
                金額 <span className="text-danger">*</span>
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted text-h2">¥</span>
                <input
                  id="amount"
                  type="number"
                  min="1"
                  step="1"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                  placeholder="0"
                  className="w-full pl-8 pr-3 py-2 min-h-touch border border-border rounded-medium text-h2 font-bold focus:outline-none focus:ring-2 focus:ring-focus bg-surface text-text"
                />
                {/* 部品 amount の大事さ: 目立たせる (設計の importance: high) */}
              </div>
            </div>

            {/* メモ */}
            <div>
              <label htmlFor="memo" className="block text-body font-medium text-text mb-1">
                メモ
              </label>
              {/* 長い文: 折り返して全部出す (設計の longText: wrap) */}
              <textarea
                id="memo"
                rows={2}
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                placeholder="任意"
                className="w-full px-3 py-2 min-h-touch border border-border rounded-medium text-body break-words resize-y focus:outline-none focus:ring-2 focus:ring-focus bg-surface text-text"
              />
            </div>

            {error && <p className="text-danger text-body">{error}</p>}

            <button
              type="submit"
              disabled={submitting || loading}
              className="w-full py-2.5 bg-primary text-on-primary rounded-medium text-body font-medium pressable touch-target focus:outline-none focus:ring-2 focus:ring-focus disabled:opacity-50"
            >
              {submitting ? '登録中...' : '登録する'}
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
