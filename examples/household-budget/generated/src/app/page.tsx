'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '../lib/api';

interface Summary {
  monthlyIncome: number;
  monthlyExpense: number;
  balance: number;
}

interface TransactionRow {
  id: number;
  occurredOn: string;
  amount: number;
  memo: string | null;
  categoryName: string;
  categoryType: string;
  categoryColor: string;
  accountName: string;
}

interface DashboardData {
  summary: Summary;
  recentTransactionRows: TransactionRow[];
}

function formatCurrency(value: number): string {
  return `¥${value.toLocaleString('ja-JP')}`;
}

export default function DashboardPage() {
  const router = useRouter();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = localStorage.getItem('accessToken');
    if (!token) {
      router.replace('/login');
      return;
    }
    apiFetch<DashboardData>('/api/dashboard')
      .then((d) => setData(d))
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [router]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="text-text-muted">読み込み中...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="text-danger">{error}</p>
      </div>
    );
  }

  const summary = data?.summary ?? { monthlyIncome: 0, monthlyExpense: 0, balance: 0 };
  const rows = data?.recentTransactionRows ?? [];

  return (
    <main className="min-h-screen bg-background p-6">
      {/* Header */}
      <div className="max-w-4xl mx-auto">
        <div className="flex items-center justify-between mb-8">
          <h1 className="text-h1 font-bold text-text">家計簿ダッシュボード</h1>
          <button
            onClick={() => router.push('/transactions/new')}
            className="bg-primary text-on-primary px-4 py-2 rounded-medium text-body font-medium pressable touch-target transition-colors"
          >
            + 取引を追加
          </button>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8">
          <div className="bg-surface rounded-large shadow-sm border border-border p-5">
            <p className="text-small font-medium text-text-muted uppercase tracking-wide mb-1">今月の収入</p>
            <p className="text-h1 font-bold text-success">{formatCurrency(summary.monthlyIncome)}</p>
          </div>
          <div className="bg-surface rounded-large shadow-sm border border-border p-5">
            <p className="text-small font-medium text-text-muted uppercase tracking-wide mb-1">今月の支出</p>
            <p className="text-h1 font-bold text-danger">{formatCurrency(summary.monthlyExpense)}</p>
          </div>
          <div className="bg-surface rounded-large shadow-sm border border-border p-5">
            <p className="text-small font-medium text-text-muted uppercase tracking-wide mb-1">今月の収支</p>
            <p className={`text-h1 font-bold ${summary.balance >= 0 ? 'text-primary' : 'text-danger'}`}>
              {formatCurrency(summary.balance)}
            </p>
          </div>
        </div>

        {/* Recent Transactions */}
        <div className="bg-surface rounded-large shadow-sm border border-border p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-h3 font-semibold text-text">直近の取引</h2>
            <button
              onClick={() => router.push('/transactions')}
              className="text-body text-primary hover:underline"
            >
              全取引を見る
            </button>
          </div>
          {rows.length === 0 ? (
            <p className="text-body text-text-muted text-center py-8">取引がありません</p>
          ) : (
            <ul className="divide-y divide-border">
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="flex items-center justify-between py-3 cursor-pointer hover:bg-background rounded-medium px-2 -mx-2"
                  onClick={() => router.push(`/transactions/${row.id}/edit`)}
                >
                  <div className="flex items-center gap-3">
                    <span
                      className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                      style={{ backgroundColor: row.categoryColor || 'var(--color-text-muted)' }}
                    />
                    <div>
                      <p className="text-body font-medium text-text">{row.categoryName}</p>
                      <p className="text-small text-text-muted">{row.occurredOn} · {row.accountName}</p>
                    </div>
                  </div>
                  <span
                    className={`text-body font-semibold ${
                      row.categoryType === 'income' ? 'text-success' : 'text-danger'
                    }`}
                  >
                    {row.categoryType === 'income' ? '+' : '-'}
                    {formatCurrency(row.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Quick Navigation */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6">
          {[
            { label: '取引一覧', href: '/transactions' },
            { label: '月次レポート', href: '/reports/monthly' },
            { label: 'カテゴリ管理', href: '/categories' },
          ].map((item) => (
            <button
              key={item.href}
              onClick={() => router.push(item.href)}
              className="bg-surface rounded-large border border-border shadow-sm py-3 px-4 text-body font-medium text-text-muted hover:bg-primary-soft transition-colors"
            >
              {item.label}
            </button>
          ))}
          <button
            onClick={() => {
              localStorage.removeItem('accessToken');
              router.push('/login');
            }}
            className="bg-surface rounded-large border border-border shadow-sm py-3 px-4 text-body font-medium text-text-muted hover:bg-danger-soft hover:text-danger transition-colors"
          >
            ログアウト
          </button>
        </div>
      </div>
    </main>
  );
}
