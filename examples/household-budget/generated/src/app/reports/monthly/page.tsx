'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '../../../lib/api';

interface CategoryBreakdownItem {
  categoryName: string;
  categoryType: string;
  color: string;
  amount: number;
}

interface MonthlyReport {
  yearMonth: string;
  totalIncome: number;
  totalExpense: number;
  categoryBreakdown: CategoryBreakdownItem[];
}

function formatCurrency(value: number): string {
  return `¥${value.toLocaleString('ja-JP')}`;
}

function currentYearMonth(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export default function MonthlyReportPage() {
  const router = useRouter();
  const [yearMonth, setYearMonth] = useState(currentYearMonth());
  const [report, setReport] = useState<MonthlyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchReport = useCallback((ym: string) => {
    setLoading(true);
    setError(null);
    apiFetch<MonthlyReport>(`/api/reports/monthly?yearMonth=${ym}`)
      .then((data) => setReport(data))
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    const token = localStorage.getItem('accessToken');
    if (!token) {
      router.replace('/login');
      return;
    }
    fetchReport(yearMonth);
  }, [router, yearMonth, fetchReport]);

  const balance = report ? report.totalIncome - report.totalExpense : 0;

  return (
    <main className="min-h-screen bg-background p-6">
      <div className="max-w-3xl mx-auto">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <button
            onClick={() => router.push('/')}
            className="text-body text-text-muted hover:text-text"
          >
            ← ダッシュボード
          </button>
          <h1 className="text-h1 font-bold text-text">月次レポート</h1>
        </div>

        {/* Year-month selector */}
        <div className="bg-surface rounded-large shadow-sm border border-border p-4 mb-6 flex items-center gap-3">
          <label htmlFor="yearMonth" className="text-body font-medium text-text-muted">
            対象月:
          </label>
          <input
            id="yearMonth"
            type="month"
            value={yearMonth}
            onChange={(e) => setYearMonth(e.target.value)}
            className="px-3 py-1.5 border border-border rounded-medium text-body focus:outline-none focus:ring-2 focus:ring-focus bg-surface text-text"
          />
        </div>

        {loading ? (
          // 部品 categoryBreakdown の読み込み中: 回る印 + 「集計しています」(設計の loading / loadingText)
          <div className="flex items-center justify-center gap-sm py-20" role="status" aria-live="polite">
            <span className="w-5 h-5 rounded-full border-2 border-border border-t-primary animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <p className="text-text-muted">集計しています</p>
          </div>
        ) : error ? (
          <div className="flex items-center justify-center py-20">
            <p className="text-danger">{error}</p>
          </div>
        ) : report ? (
          <>
            {/* KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
              <div className="bg-surface rounded-large shadow-sm border border-border p-5">
                <p className="text-small font-medium text-text-muted uppercase tracking-wide mb-1">収入合計</p>
                <p className="text-h2 font-bold text-success">{formatCurrency(report.totalIncome)}</p>
              </div>
              <div className="bg-surface rounded-large shadow-sm border border-border p-5">
                <p className="text-small font-medium text-text-muted uppercase tracking-wide mb-1">支出合計</p>
                <p className="text-h2 font-bold text-danger">{formatCurrency(report.totalExpense)}</p>
              </div>
              <div className="bg-surface rounded-large shadow-sm border border-border p-5">
                <p className="text-small font-medium text-text-muted uppercase tracking-wide mb-1">差引残高</p>
                {/* 部品 netBalance の大事さ: 目立たせる (設計の importance: high) */}
                <p className={`text-h1 font-bold ${balance >= 0 ? 'text-primary' : 'text-danger'}`}>
                  {formatCurrency(balance)}
                </p>
              </div>
            </div>

            {/* Category Breakdown */}
            <div className="bg-surface rounded-large shadow-sm border border-border p-6">
              <h2 className="text-h3 font-semibold text-text mb-4">カテゴリ別内訳</h2>
              {report.categoryBreakdown.length === 0 ? (
                // 部品 categoryBreakdown の空のとき: 文と次の操作 (設計の emptyText / emptyAction → 画面 transaction-create)
                <div className="flex flex-col items-center gap-md py-8 text-center">
                  <p className="text-text-muted text-body">この月の支出はまだありません</p>
                  <button
                    onClick={() => router.push('/transactions/new')}
                    className="bg-primary text-on-primary px-md rounded-medium text-body font-medium touch-target pressable"
                  >
                    取引を入力する
                  </button>
                </div>
              ) : (
                <table className="w-full text-body">
                  <thead>
                    <tr className="text-left text-small font-medium text-text-muted uppercase tracking-wide border-b border-border">
                      <th className="pb-2">カテゴリ</th>
                      <th className="pb-2">種別</th>
                      <th className="pb-2 text-right">金額</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {report.categoryBreakdown.map((item, idx) => (
                      <tr key={idx} className="hover:bg-background">
                        <td className="py-3">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                              style={{ backgroundColor: item.color || 'var(--color-text-muted)' }}
                            />
                            {/* 長い文: 2 行で切る (設計の longText: clamp / maxLines: 2) */}
                            <span className="line-clamp-2 break-words" title={item.categoryName}>{item.categoryName}</span>
                          </div>
                        </td>
                        <td className="py-3">
                          <span
                            className={`text-small font-medium px-2 py-0.5 rounded-full whitespace-nowrap ${
                              item.categoryType === 'income'
                                ? 'bg-success-soft text-success'
                                : 'bg-danger-soft text-danger'
                            }`}
                          >
                            {item.categoryType === 'income' ? '収入' : '支出'}
                          </span>
                        </td>
                        <td className={`py-3 text-right font-semibold ${
                          item.categoryType === 'income' ? 'text-success' : 'text-danger'
                        }`}>
                          {formatCurrency(item.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        ) : null}
      </div>
    </main>
  );
}
