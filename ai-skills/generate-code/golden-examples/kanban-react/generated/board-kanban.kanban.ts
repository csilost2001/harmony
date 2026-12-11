// 生成: Harmony のビュー定義「ボード (カンバン)」(board-kanban) と状態遷移 CardState から (npm run export:kanban)。手で直さない
// 列と、人が引いて動かせる遷移 (manual) と、その呼び先。部品は ./Kanban.tsx
import type { KanbanConfig } from './kanban-model';

export const boardKanbanConfig: KanbanConfig = {
  "id": "board-kanban",
  "title": "ボード (カンバン)",
  "groupBy": "state",
  "keyColumn": "id",
  "versionColumn": "version",
  "narrowLayout": "stack",
  "cardLink": {
    "screenId": "card-detail",
    "path": "/cards/:cardId",
    "args": [
      {
        "name": "cardId",
        "column": "id"
      }
    ]
  },
  "readOnlyWhen": {
    "column": "claimedBy"
  },
  "cardColumns": [
    {
      "name": "number",
      "label": "番号"
    },
    {
      "name": "title",
      "label": "題"
    },
    {
      "name": "priority",
      "label": "優先度"
    },
    {
      "name": "claimedBy",
      "label": "担当"
    }
  ],
  "stateLabels": {
    "Draft": "起票",
    "Ready": "対応待ち",
    "Working": "対応中",
    "Waiting": "判断待ち",
    "Stopped": "止まった",
    "ReviewReady": "レビュー待ち",
    "Reviewing": "レビュー中",
    "Confirming": "確認待ち",
    "Done": "完了"
  },
  "lanes": [
    {
      "id": "draft",
      "label": "起票",
      "states": [
        "Draft"
      ]
    },
    {
      "id": "ready",
      "label": "対応待ち",
      "states": [
        "Ready"
      ]
    },
    {
      "id": "working",
      "label": "対応中",
      "states": [
        "Working"
      ]
    },
    {
      "id": "needsHuman",
      "label": "人の手が要る",
      "states": [
        "Waiting",
        "Stopped"
      ]
    },
    {
      "id": "review",
      "label": "レビュー",
      "states": [
        "ReviewReady",
        "Reviewing"
      ]
    },
    {
      "id": "confirming",
      "label": "確認待ち",
      "states": [
        "Confirming"
      ]
    },
    {
      "id": "done",
      "label": "完了",
      "states": [
        "Done"
      ]
    }
  ],
  "moves": [
    {
      "from": "Draft",
      "to": "Ready",
      "lane": "ready",
      "call": {
        "method": "POST",
        "path": "/api/cards/:id/transition",
        "keyInput": "id",
        "toInput": "to",
        "versionInput": "version"
      }
    },
    {
      "from": "Confirming",
      "to": "Done",
      "lane": "done",
      "call": {
        "method": "POST",
        "path": "/api/cards/:cardId/complete",
        "keyInput": "cardId",
        "toInput": null,
        "versionInput": "version"
      }
    },
    {
      "from": "Confirming",
      "to": "Ready",
      "lane": "ready",
      "call": {
        "method": "POST",
        "path": "/api/cards/:id/transition",
        "keyInput": "id",
        "toInput": "to",
        "versionInput": "version"
      }
    },
    {
      "from": "Stopped",
      "to": "Ready",
      "lane": "ready",
      "call": {
        "method": "POST",
        "path": "/api/cards/:id/transition",
        "keyInput": "id",
        "toInput": "to",
        "versionInput": "version"
      }
    },
    {
      "from": "Ready",
      "to": "Draft",
      "lane": "draft",
      "call": {
        "method": "POST",
        "path": "/api/cards/:id/transition",
        "keyInput": "id",
        "toInput": "to",
        "versionInput": "version"
      }
    },
    {
      "from": "Waiting",
      "to": "Draft",
      "lane": "draft",
      "call": {
        "method": "POST",
        "path": "/api/cards/:id/transition",
        "keyInput": "id",
        "toInput": "to",
        "versionInput": "version"
      }
    },
    {
      "from": "Stopped",
      "to": "Draft",
      "lane": "draft",
      "call": {
        "method": "POST",
        "path": "/api/cards/:id/transition",
        "keyInput": "id",
        "toInput": "to",
        "versionInput": "version"
      }
    }
  ]
};
