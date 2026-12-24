# 同じ直しをしたときの差分の前後 (いまの形 / 勧める形)

同梱のサンプル (`examples/retail`) の写しで、Harmony の保存そのもので直したときの差分 (先に書き方をそろえた写し)。
作り方は [make-diffs.mjs](../make-diffs.mjs) の頭の注を見る。勧める形では、足した設計のファイルに並びの `order` の 1 行も入る (この写しでは省いた)。

## 画面を足す

変わったファイル・行 (消したファイルの中身は数えない): いまの形 3 ファイル・44 行 / 勧める形 2 ファイル・30 行

### いまの形

```diff
== harmony/screen-flow-positions.json
@@ -87,6 +87,12 @@
       "width": 320,
       "height": 540,
       "color": "#6c757d"
+    },
+    "member-list": {
+      "x": 1100,
+      "y": 150,
+      "width": 200,
+      "height": 100
     }
   },
   "transitions": {
@@ -101,5 +107,5 @@
     "tr-complete-to-dashboard": {},
     "tr-complete-to-orderlist": {}
   },
-  "updatedAt": "2026-05-02T00:00:00.000Z"
+  "updatedAt": "2026-12-24T16:41:10.713Z"
 }

== harmony/screens/member-list.json (新しいファイル)
@@ -0,0 +1,24 @@
+{
+  "$schema": "../../../../schemas/v3/screen.v3.schema.json",
+  "id": "member-list",
+  "uuid": "d4a6706f-ae12-43b8-8e60-3bb693b2f056",
+  "name": "画面 member-list",
+  "createdAt": "2026-12-24T16:41:10.713Z",
+  "updatedAt": "2026-12-24T16:41:10.726Z",
+  "kind": "list",
+  "path": "/member-list",
+  "items": [],
+  "layout": {
+    "version": 1,
+    "nodes": [
+      {
+        "id": "pageTitle",
+        "type": "heading",
+        "props": {
+          "text": "画面 member-list",
+          "level": 1
+        }
+      }
+    ]
+  }
+}

== harmony.json
@@ -9,7 +9,7 @@
     "description": "EC・店舗 POS・在庫管理のミックス業態の業務システムサンプル。商品検索、カート、注文確定、配送指示の 4 シナリオを軸に画面・処理フロー・テーブル・規約・拡張を完結させた **リリース時 examples 候補** (#680 / #706)。",
     "maturity": "draft",
     "createdAt": "2026-05-02T00:00:00.000Z",
-    "updatedAt": "2026-05-02T00:00:00.000Z",
+    "updatedAt": "2026-12-24T16:41:10.713Z",
     "mode": "upstream"
   },
   "extensionsApplied": [
@@ -172,6 +172,16 @@
         "kind": "other",
         "purpose": "gadget",
         "hasDesign": true
+      },
+      {
+        "id": "member-list",
+        "no": 15,
+        "name": "画面 member-list",
+        "updatedAt": "2026-12-24T16:41:10.726Z",
+        "kind": "list",
+        "purpose": "page",
+        "path": "/member-list",
+        "hasDesign": false
       }
     ],
     "tables": [
```

### 勧める形

```diff
== harmony/screen-flow-positions/member-list.json (新しいファイル)
@@ -0,0 +1,6 @@
+{
+  "x": 1100,
+  "y": 150,
+  "width": 200,
+  "height": 100
+}

== harmony/screens/member-list.json (新しいファイル)
@@ -0,0 +1,24 @@
+{
+  "$schema": "../../../../schemas/v3/screen.v3.schema.json",
+  "id": "member-list",
+  "uuid": "d4a6706f-ae12-43b8-8e60-3bb693b2f056",
+  "name": "画面 member-list",
+  "createdAt": "2026-12-24T16:41:10.713Z",
+  "updatedAt": "2026-12-24T16:41:10.726Z",
+  "kind": "list",
+  "path": "/member-list",
+  "items": [],
+  "layout": {
+    "version": 1,
+    "nodes": [
+      {
+        "id": "pageTitle",
+        "type": "heading",
+        "props": {
+          "text": "画面 member-list",
+          "level": 1
+        }
+      }
+    ]
+  }
+}
```

## テーブルの列を足す (テーブル X を直す)

変わったファイル・行 (消したファイルの中身は数えない): いまの形 2 ファイル・16 行 / 勧める形 1 ファイル・10 行

### いまの形

```diff
== harmony/tables/cart-item.json
@@ -6,7 +6,7 @@
   "description": "カートに追加された商品明細を管理するトランザクションテーブル。(cart_id, product_id, store_id) の複合 UNIQUE 制約で店舗単位の重複排除を行う。同一商品でも別店舗から購入する場合は別行として保持する (multi-store inventory 整合)。カート追加 (S-2) の中心テーブル。",
   "maturity": "committed",
   "createdAt": "2026-05-02T00:00:00.000Z",
-  "updatedAt": "2026-05-03T00:00:00.000Z",
+  "updatedAt": "2026-12-24T16:41:27.763Z",
   "physicalName": "cart_items",
   "category": "トランザクション",
   "comment": "カート明細。(cart_id, product_id, store_id) で重複排除し、quantity で数量を保持する。",
@@ -92,6 +92,14 @@
       "notNull": true,
       "defaultValue": "CURRENT_TIMESTAMP",
       "comment": "最終更新日時"
+    },
+    {
+      "id": "col-extra-cart-item",
+      "physicalName": "extra_note",
+      "name": "備考",
+      "dataType": "VARCHAR",
+      "length": 200,
+      "notNull": false
     }
   ],
   "indexes": [

== harmony.json
@@ -9,7 +9,7 @@
     "description": "EC・店舗 POS・在庫管理のミックス業態の業務システムサンプル。商品検索、カート、注文確定、配送指示の 4 シナリオを軸に画面・処理フロー・テーブル・規約・拡張を完結させた **リリース時 examples 候補** (#680 / #706)。",
     "maturity": "draft",
     "createdAt": "2026-05-02T00:00:00.000Z",
-    "updatedAt": "2026-05-02T00:00:00.000Z",
+    "updatedAt": "2026-12-24T16:41:27.763Z",
     "mode": "upstream"
   },
   "extensionsApplied": [
@@ -229,11 +229,11 @@
         "id": "cart-item",
         "no": 6,
         "name": "カート明細",
-        "updatedAt": "2026-05-03T00:00:00.000Z",
+        "updatedAt": "2026-12-24T16:41:27.763Z",
         "maturity": "committed",
         "physicalName": "cart_items",
         "category": "トランザクション",
-        "columnCount": 8
+        "columnCount": 9
       },
       {
         "id": "order",
```

### 勧める形

```diff
== harmony/tables/cart-item.json
@@ -6,7 +6,7 @@
   "description": "カートに追加された商品明細を管理するトランザクションテーブル。(cart_id, product_id, store_id) の複合 UNIQUE 制約で店舗単位の重複排除を行う。同一商品でも別店舗から購入する場合は別行として保持する (multi-store inventory 整合)。カート追加 (S-2) の中心テーブル。",
   "maturity": "committed",
   "createdAt": "2026-05-02T00:00:00.000Z",
-  "updatedAt": "2026-05-03T00:00:00.000Z",
+  "updatedAt": "2026-12-24T16:41:27.763Z",
   "physicalName": "cart_items",
   "category": "トランザクション",
   "comment": "カート明細。(cart_id, product_id, store_id) で重複排除し、quantity で数量を保持する。",
@@ -92,6 +92,14 @@
       "notNull": true,
       "defaultValue": "CURRENT_TIMESTAMP",
       "comment": "最終更新日時"
+    },
+    {
+      "id": "col-extra-cart-item",
+      "physicalName": "extra_note",
+      "name": "備考",
+      "dataType": "VARCHAR",
+      "length": 200,
+      "notNull": false
     }
   ],
   "indexes": [
```

## 画面を消す

変わったファイル・行 (消したファイルの中身は数えない): いまの形 3 ファイル・63 行 / 勧める形 4 ファイル・0 行

### いまの形

```diff
== harmony/screen-flow-positions.json
@@ -7,12 +7,6 @@
       "width": 200,
       "height": 80
     },
-    "product-search": {
-      "x": 100,
-      "y": 280,
-      "width": 200,
-      "height": 80
-    },
     "inventory-list": {
       "x": 800,
       "y": 280,
@@ -90,16 +84,14 @@
     }
   },
   "transitions": {
-    "tr-search-to-cart": {},
     "tr-cart-to-confirm": {},
     "tr-confirm-to-complete": {},
     "tr-orderlist-to-dispatch": {},
-    "tr-dashboard-to-search": {},
     "tr-dashboard-to-cart": {},
     "tr-dashboard-to-orderlist": {},
     "tr-dashboard-to-inventory": {},
     "tr-complete-to-dashboard": {},
     "tr-complete-to-orderlist": {}
   },
-  "updatedAt": "2026-05-02T00:00:00.000Z"
+  "updatedAt": "2026-12-24T16:41:45.638Z"
 }

== harmony/screens/product-search.json (ファイルを消した: 251 行)
== harmony.json
@@ -9,7 +9,7 @@
     "description": "EC・店舗 POS・在庫管理のミックス業態の業務システムサンプル。商品検索、カート、注文確定、配送指示の 4 シナリオを軸に画面・処理フロー・テーブル・規約・拡張を完結させた **リリース時 examples 候補** (#680 / #706)。",
     "maturity": "draft",
     "createdAt": "2026-05-02T00:00:00.000Z",
-    "updatedAt": "2026-05-02T00:00:00.000Z",
+    "updatedAt": "2026-12-24T16:41:45.638Z",
     "mode": "upstream"
   },
   "extensionsApplied": [
@@ -33,20 +33,9 @@
         "groupId": "back-office",
         "hasDesign": true
       },
-      {
-        "id": "product-search",
-        "no": 2,
-        "name": "商品検索",
-        "updatedAt": "2026-05-03T00:00:00.000Z",
-        "maturity": "committed",
-        "kind": "search",
-        "path": "/products/search",
-        "groupId": "customer-facing",
-        "hasDesign": true
-      },
       {
         "id": "inventory-list",
-        "no": 3,
+        "no": 2,
         "name": "在庫一覧",
         "updatedAt": "2026-05-02T00:00:00.000Z",
         "maturity": "committed",
@@ -57,7 +46,7 @@
       },
       {
         "id": "cart",
-        "no": 4,
+        "no": 3,
         "name": "カート",
         "updatedAt": "2026-05-03T00:00:00.000Z",
         "maturity": "committed",
@@ -68,7 +57,7 @@
       },
       {
         "id": "cart-confirm",
-        "no": 5,
+        "no": 4,
         "name": "カート確認",
         "updatedAt": "2026-05-02T00:00:00.000Z",
         "maturity": "committed",
@@ -79,7 +68,7 @@
       },
       {
         "id": "order-complete",
-        "no": 6,
+        "no": 5,
         "name": "注文完了",
         "updatedAt": "2026-05-02T00:00:00.000Z",
         "maturity": "committed",
@@ -90,7 +79,7 @@
       },
       {
         "id": "order-list",
-        "no": 7,
+        "no": 6,
         "name": "注文一覧",
         "updatedAt": "2026-05-02T00:00:00.000Z",
         "maturity": "committed",
@@ -101,7 +90,7 @@
       },
       {
         "id": "shipment-dispatch",
-        "no": 8,
+        "no": 7,
         "name": "配送指示",
         "updatedAt": "2026-05-02T00:00:00.000Z",
         "maturity": "committed",
@@ -112,7 +101,7 @@
       },
       {
         "id": "product-master",
-        "no": 9,
+        "no": 8,
         "name": "商品マスター",
         "updatedAt": "2026-05-02T00:00:00.000Z",
         "maturity": "committed",
@@ -123,7 +112,7 @@
       },
       {
         "id": "customer-master",
-        "no": 10,
+        "no": 9,
         "name": "顧客マスター",
         "updatedAt": "2026-05-02T00:00:00.000Z",
         "maturity": "committed",
@@ -134,7 +123,7 @@
       },
       {
         "id": "store-master",
-        "no": 11,
+        "no": 10,
         "name": "店舗マスター",
         "updatedAt": "2026-05-02T00:00:00.000Z",
         "maturity": "committed",
@@ -145,7 +134,7 @@
       },
       {
         "id": "global-header",
-        "no": 12,
+        "no": 11,
         "name": "グローバルヘッダ",
         "updatedAt": "2026-05-12T00:00:00.000Z",
         "maturity": "committed",
@@ -155,7 +144,7 @@
       },
       {
         "id": "navigation-sidebar",
-        "no": 13,
+        "no": 12,
         "name": "ナビゲーションサイドバー",
         "updatedAt": "2026-05-12T00:00:00.000Z",
         "maturity": "committed",
@@ -165,7 +154,7 @@
       },
       {
         "id": "global-footer",
-        "no": 14,
+        "no": 13,
         "name": "グローバルフッタ",
         "updatedAt": "2026-05-12T00:00:00.000Z",
         "maturity": "committed",
@@ -473,14 +462,6 @@
       }
     ],
     "screenTransitions": [
-      {
-        "id": "tr-search-to-cart",
-        "sourceScreenId": "product-search",
-        "targetScreenId": "cart",
-        "label": "カートに追加",
-        "trigger": "click",
-        "kind": "navigation"
-      },
       {
         "id": "tr-cart-to-confirm",
         "sourceScreenId": "cart",
@@ -505,14 +486,6 @@
         "trigger": "click",
         "kind": "navigation"
       },
-      {
-        "id": "tr-dashboard-to-search",
-        "sourceScreenId": "dashboard",
-        "targetScreenId": "product-search",
-        "label": "商品検索 (S-1)",
-        "trigger": "click",
-        "kind": "navigation"
-      },
       {
         "id": "tr-dashboard-to-cart",
         "sourceScreenId": "dashboard",
```

### 勧める形

```diff
== harmony/screen-flow-positions/product-search.json (ファイルを消した: 6 行)
== harmony/screen-transitions/tr-dashboard-to-search.json (ファイルを消した: 8 行)
== harmony/screen-transitions/tr-search-to-cart.json (ファイルを消した: 8 行)
== harmony/screens/product-search.json (ファイルを消した: 251 行)
```

## 規約 (メッセージ) を足す

変わったファイル・行 (消したファイルの中身は数えない): いまの形 1 ファイル・6 行 / 勧める形 1 ファイル・6 行

### いまの形

```diff
== harmony/conventions/catalog.json
@@ -79,6 +79,12 @@
         "cancelWindowHours"
       ],
       "description": "キャンセル猶予経過エラーメッセージ"
+    },
+    "memberNotFound": {
+      "template": "{name} の確かめ (memberNotFound)",
+      "params": [
+        "name"
+      ]
     }
   },
   "regex": {
```

### 勧める形

```diff
== harmony/conventions/msg/memberNotFound.json (新しいファイル)
@@ -0,0 +1,6 @@
+{
+  "template": "{name} の確かめ (memberNotFound)",
+  "params": [
+    "name"
+  ]
+}
```

## 生成の記録を残す

変わったファイル・行 (消したファイルの中身は数えない): いまの形 2 ファイル・19 行 / 勧める形 3 ファイル・17 行

### いまの形

```diff
== generated/CartAdd.java (新しいファイル)
@@ -0,0 +1 @@
+// CartAdd.java

== harmony/generation.json (新しいファイル)
@@ -0,0 +1,18 @@
+{
+  "version": 1,
+  "outputs": [
+    {
+      "path": "generated/CartAdd.java",
+      "sources": [
+        {
+          "kind": "processFlow",
+          "id": "cart-add",
+          "hash": "f7d1171467c0add9a38f89d9f55a4e457177edf1e2e97d050528df5216340ecf"
+        }
+      ],
+      "at": "2026-12-24T17:11:36.317Z",
+      "outputHash": "ce18411a4529350008591bc561b824febd51c45ed1a5c5818edfb2e6968c34b0",
+      "generator": "試し"
+    }
+  ]
+}
```

### 勧める形

```diff
== generated/CartAdd.java (新しいファイル)
@@ -0,0 +1 @@
+// CartAdd.java

== harmony/generation/workspace-generated_CartAdd.java.json (新しいファイル)
@@ -0,0 +1,13 @@
+{
+  "path": "generated/CartAdd.java",
+  "sources": [
+    {
+      "kind": "processFlow",
+      "id": "cart-add",
+      "hash": "f7d1171467c0add9a38f89d9f55a4e457177edf1e2e97d050528df5216340ecf"
+    }
+  ],
+  "at": "2026-12-24T17:11:36.317Z",
+  "outputHash": "ce18411a4529350008591bc561b824febd51c45ed1a5c5818edfb2e6968c34b0",
+  "generator": "試し"
+}

== harmony/generation.json (新しいファイル)
@@ -0,0 +1,3 @@
+{
+  "version": 1
+}
```
