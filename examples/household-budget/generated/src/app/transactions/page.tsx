'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '../../lib/api';

interface TransactionRow {
  id: number;
  occurredOn: string;
  amount: number;
  memo: string | null;
  categoryId: number;
  categoryName: string;
  categoryType: string;
  categoryColor: string;
  accountId: number;
  accountName: string;
}

function formatCurrency(value: number): string {
  return `¥${value.toLocaleString('ja-JP')}`;
}

export default function TransactionsPage() {
  const router = useRouter();
  const [rows, setRows] = useState<TransactionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = localStorage.getItem('accessToken');
    if (!token) {
      router.replace('/login');
      return;
    }
    apiFetch<TransactionRow[]>('/api/transactions')
      .then((data) => setRows(data))
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [router]);

  if (loading) {
    // 部品 transactionRows の読み込み中: 骨組み + 「取引を読み込んでいます」(設計の loading: skeleton / loadingText)
    return (
      <main className="min-h-screen bg-background p-md" role="status" aria-live="polite">
        <div className="max-w-4xl mx-auto bg-surface rounded-large border border-border p-md flex flex-col gap-sm">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 rounded-medium bg-border animate-pulse motion-reduce:animate-none" />
          ))}
          <p className="text-text-muted text-small">取引を読み込んでいます</p>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="text-danger">{error}</p>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-background p-md sm:p-6">
      <div className="max-w-4xl mx-auto">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <button
              onClick={() => router.push('/')}
              className="text-body text-text-muted hover:text-text"
            >
              ← ダッシュボード
            </button>
            <h1 className="text-h1 font-bold text-text">取引一覧</h1>
          </div>
          <button
            onClick={() => router.push('/transactions/new')}
            className="bg-primary text-on-primary px-4 py-2 rounded-medium text-body font-medium pressable touch-target transition-colors"
          >
            + 新規取引
          </button>
        </div>

        {/* Transaction List */}
        <div className="bg-surface rounded-large shadow-sm border border-border">
          {rows.length === 0 ? (
            // 部品 transactionRows の空のとき: 文と次の操作 (設計の emptyText / emptyAction → 画面 transaction-create)
            <div className="py-16 px-md flex flex-col items-center gap-md text-center">
              <p className="text-text-muted text-body">まだ取引がありません。最初の 1 件を入力しましょう</p>
              <button
                onClick={() => router.push('/transactions/new')}
                className="bg-primary text-on-primary px-md rounded-medium text-body font-medium touch-target pressable"
              >
                取引を入力する
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="flex items-center justify-between gap-sm px-md sm:px-6 py-4 hover:bg-background cursor-pointer transition-colors touch-target pressable"
                  onClick={() => router.push(`/transactions/${row.id}/edit`)}
                >
                  <div className="flex items-center gap-4 min-w-0">
                    <span
                      className="w-3 h-3 rounded-full flex-shrink-0"
                      style={{ backgroundColor: row.categoryColor || 'var(--color-text-muted)' }}
                    />
                    <div className="min-w-0">
                      <p className="text-body font-medium text-text">{row.categoryName}</p>
                      {/* 長い文: 1 行で切る (設計の longText: clamp / maxLines: 1) */}
                      <p className="text-small text-text-muted line-clamp-1 break-all" title={[row.occurredOn, row.accountName, row.memo].filter(Boolean).join(' · ')}>
                        {row.occurredOn} · {row.accountName}
                        {row.memo ? ` · ${row.memo}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 flex-shrink-0">
                    <span
                      className={`text-body font-semibold ${
                        row.categoryType === 'income' ? 'text-success' : 'text-danger'
                      }`}
                    >
                      {row.categoryType === 'income' ? '+' : '-'}
                      {formatCurrency(row.amount)}
                    </span>
                    <span className="text-text-muted text-small">›</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </main>
  );
}
