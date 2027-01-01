'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '../../lib/api';

interface Category {
  id: number;
  name: string;
  category_type: string;
  icon: string | null;
  color: string;
}

export default function CategoriesPage() {
  const router = useRouter();
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = localStorage.getItem('accessToken');
    if (!token) {
      router.replace('/login');
      return;
    }
    apiFetch<Category[]>('/api/categories')
      .then((data) => setCategories(data))
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [router]);

  const incomeCategories = categories.filter((c) => c.category_type === 'income');
  const expenseCategories = categories.filter((c) => c.category_type === 'expense');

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
          <h1 className="text-h1 font-bold text-text">カテゴリ管理</h1>
        </div>

        {/* Income Categories */}
        <div className="mb-6">
          <h2 className="text-body font-semibold text-text-muted uppercase tracking-wide mb-3">
            収入カテゴリ ({incomeCategories.length})
          </h2>
          <div className="bg-surface rounded-large shadow-sm border border-border">
            {incomeCategories.length === 0 ? (
              <p className="text-center text-text-muted text-body py-8">収入カテゴリがありません</p>
            ) : (
              <ul className="divide-y divide-border">
                {incomeCategories.map((cat) => (
                  <li key={cat.id} className="flex items-center gap-4 px-6 py-4">
                    <span
                      className="w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center text-on-primary text-small font-bold"
                      style={{ backgroundColor: cat.color || 'var(--color-text-muted)' }}
                    >
                      {cat.icon || cat.name.charAt(0)}
                    </span>
                    <div>
                      <p className="text-body font-medium text-text">{cat.name}</p>
                      <p className="text-small text-success">収入</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Expense Categories */}
        <div>
          <h2 className="text-body font-semibold text-text-muted uppercase tracking-wide mb-3">
            支出カテゴリ ({expenseCategories.length})
          </h2>
          <div className="bg-surface rounded-large shadow-sm border border-border">
            {expenseCategories.length === 0 ? (
              <p className="text-center text-text-muted text-body py-8">支出カテゴリがありません</p>
            ) : (
              <ul className="divide-y divide-border">
                {expenseCategories.map((cat) => (
                  <li key={cat.id} className="flex items-center gap-4 px-6 py-4">
                    <span
                      className="w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center text-on-primary text-small font-bold"
                      style={{ backgroundColor: cat.color || 'var(--color-text-muted)' }}
                    >
                      {cat.icon || cat.name.charAt(0)}
                    </span>
                    <div>
                      <p className="text-body font-medium text-text">{cat.name}</p>
                      <p className="text-small text-danger">支出</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
