/**
 * ConstraintsTab — rendering smoke (#1146)
 *
 * empty 状態 / unique / check / foreignKey の表示 / kindBadge & summary 出力を検証。
 * tableStore の addConstraint / removeConstraint は pure function、mock 不要。
 */

import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render } from "@testing-library/react";
import { ConstraintsTab } from "./ConstraintsTab";
import type {
  Table,
  TableId,
  LocalId,
  PhysicalName,
  DisplayName,
  Timestamp,
  Constraint,
} from "../../types/v3";

const TABLE_A_ID = "users" as TableId;
const TABLE_B_ID = "orgs" as TableId;

function makeTable(over: Record<string, unknown> = {}): Table {
  return ({
    id: TABLE_A_ID,
    uuid: "11111111-1111-4111-8111-111111111111",
    name: "Users" as DisplayName,
    physicalName: "users" as PhysicalName,
    columns: [
      { id: "c1" as LocalId, physicalName: "id" as PhysicalName, name: "ID" as DisplayName, dataType: "INTEGER", primaryKey: true },
      { id: "c2" as LocalId, physicalName: "email" as PhysicalName, name: "Email" as DisplayName, dataType: "VARCHAR", length: 255 },
    ],
    createdAt: "2026-05-17T00:00:00.000Z" as Timestamp,
    updatedAt: "2026-05-17T00:00:00.000Z" as Timestamp,
    ...over,
  } as unknown) as Table;
}

describe("ConstraintsTab", () => {
  it("shows empty state when there are no constraints", () => {
    const { container } = render(
      <ConstraintsTab table={makeTable()} update={vi.fn()} allTables={[]} />,
    );

    expect(container.querySelector(".constraints-empty")).not.toBeNull();
    expect(container.textContent).toContain("制約がまだありません");
  });

  it("renders unique constraint summary", () => {
    const uniqueConstraint = ({
      id: "cn-1",
      kind: "unique",
      physicalName: "uq_users_email" as PhysicalName,
      columnIds: ["c2" as LocalId],
    } as unknown) as Constraint;
    const table = makeTable({ constraints: [uniqueConstraint] });
    const { container } = render(
      <ConstraintsTab table={table} update={vi.fn()} allTables={[]} />,
    );

    expect(container.textContent).toContain("UNIQUE");
    expect(container.textContent).toContain("email");
  });

  it("renders check constraint with expression", () => {
    const checkConstraint = ({
      id: "cn-2",
      kind: "check",
      physicalName: "ck_users_id_positive" as PhysicalName,
      expression: "id > 0",
    } as unknown) as Constraint;
    const table = makeTable({ constraints: [checkConstraint] });
    const { container } = render(
      <ConstraintsTab table={table} update={vi.fn()} allTables={[]} />,
    );

    expect(container.textContent).toContain("CHECK");
    expect(container.textContent).toContain("id > 0");
  });

  it("renders foreignKey constraint with referenced table", () => {
    const fkConstraint = ({
      id: "cn-3",
      kind: "foreignKey",
      physicalName: "fk_users_org" as PhysicalName,
      columnIds: ["c2" as LocalId],
      referencedTableId: TABLE_B_ID,
      referencedColumnIds: ["c-other" as LocalId],
    } as unknown) as Constraint;
    const refTable = makeTable({
      id: TABLE_B_ID,
      physicalName: "orgs" as PhysicalName,
      columns: [
        { id: "c-other" as LocalId, physicalName: "org_id" as PhysicalName, name: "OrgID" as DisplayName, dataType: "INTEGER", primaryKey: true },
      ],
    });
    const srcTable = makeTable({ constraints: [fkConstraint] });
    const { container } = render(
      <ConstraintsTab table={srcTable} update={vi.fn()} allTables={[srcTable, refTable]} />,
    );

    expect(container.textContent).toContain("FK");
    expect(container.textContent).toContain("orgs");
    expect(container.textContent).toContain("org_id");
  });

  it("opens add menu when 制約を追加 button is clicked", () => {
    const { container } = render(
      <ConstraintsTab table={makeTable()} update={vi.fn()} allTables={[]} />,
    );

    expect(container.querySelector(".constraints-add-menu")).toBeNull();
    const addBtn = container.querySelector<HTMLButtonElement>(".constraints-toolbar .tbl-btn-primary");
    fireEvent.click(addBtn!);
    expect(container.querySelector(".constraints-add-menu")).not.toBeNull();
  });

  it("invokes update with addConstraint when UNIQUE menu item is clicked", () => {
    const updateFn = vi.fn();
    const { container } = render(
      <ConstraintsTab table={makeTable()} update={updateFn} allTables={[]} />,
    );

    fireEvent.click(container.querySelector<HTMLButtonElement>(".constraints-toolbar .tbl-btn-primary")!);
    const uniqueItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".constraints-add-menu button"),
    ).find((b) => b.textContent?.includes("UNIQUE"));
    expect(uniqueItem).toBeTruthy();
    fireEvent.click(uniqueItem!);

    expect(updateFn).toHaveBeenCalledTimes(1);
  });

  describe("外部キーの候補", () => {
    const orgs = ({
      id: TABLE_B_ID, name: "Orgs", physicalName: "orgs",
      columns: [{ id: "o1", physicalName: "id", name: "ID", dataType: "INTEGER", primaryKey: true }],
    } as unknown) as Table;
    const users = makeTable({
      columns: [
        { id: "c1", physicalName: "id", name: "ID", dataType: "INTEGER", primaryKey: true },
        { id: "c2", physicalName: "org_id", name: "組織", dataType: "INTEGER" },
      ],
    });

    it("カラム名から外部キーの候補を出し、「外部キーにする」で制約を足す", () => {
      const update = vi.fn();
      const { getByTestId, container } = render(<ConstraintsTab table={users} update={update} allTables={[users, orgs]} />);
      expect(container.textContent).toContain("users.org_id");
      expect(container.textContent).toContain("orgs.id");
      fireEvent.click(getByTestId("fk-suggest-add-org_id"));
      expect(update).toHaveBeenCalledTimes(1);
      const t = JSON.parse(JSON.stringify(users)) as Table;
      update.mock.calls[0][0](t);
      expect(t.constraints?.[0]).toMatchObject({ kind: "foreignKey", columnIds: ["c2"], referencedTableId: TABLE_B_ID, referencedColumnIds: ["o1"] });
    });

    it("候補が無ければ候補の欄を出さない", () => {
      const { queryByTestId } = render(<ConstraintsTab table={makeTable()} update={vi.fn()} allTables={[]} />);
      expect(queryByTestId("fk-suggestions")).toBeNull();
    });
  });

  describe("排他制約 (#1846)", () => {
    const contracts = makeTable({
      columns: [
        { id: "c1", physicalName: "id", name: "ID", dataType: "BIGINT", primaryKey: true },
        { id: "c2", physicalName: "target_id", name: "対象", dataType: "BIGINT" },
        { id: "c3", physicalName: "valid_from", name: "開始", dataType: "DATE" },
        { id: "c4", physicalName: "valid_to", name: "終了", dataType: "DATE" },
      ],
    });
    /** 画面の編集と同じく、update で直した写しを描き直す */
    function Harness({ onChange }: { onChange: (t: Table) => void }) {
      const [t, setT] = useState<Table>(() => JSON.parse(JSON.stringify(contracts)) as Table);
      return <ConstraintsTab table={t} allTables={[t]} update={(fn) => setT((cur) => { const next = JSON.parse(JSON.stringify(cur)) as Table; fn(next); onChange(next); return next; })} />;
    }
    it("足して、期間の重なりを断る形にし、演算子を直し、要素を消せる。一覧に要約が出る", () => {
      let last: Table | null = null;
      const { getByTestId, container, queryByTestId } = render(<Harness onChange={(t) => { last = t; }} />);
      fireEvent.click(container.querySelector<HTMLButtonElement>(".constraints-toolbar .tbl-btn-primary")!);
      fireEvent.click(getByTestId("constraint-add-exclusion"));
      expect(getByTestId("exclusion-editor")).toBeTruthy();
      fireEvent.change(getByTestId("exclusion-preset-target"), { target: { value: "c2" } });
      fireEvent.change(getByTestId("exclusion-preset-from"), { target: { value: "c3" } });
      fireEvent.change(getByTestId("exclusion-preset-to"), { target: { value: "c4" } });
      fireEvent.click(getByTestId("exclusion-preset-apply"));
      const ex = () => last!.constraints!.find((c) => c.kind === "exclusion") as Extract<Constraint, { kind: "exclusion" }>;
      expect(ex().elements).toEqual([{ columnId: "c2", operator: "=" }, { expression: "daterange(valid_from, valid_to, '[]')", operator: "&&" }]);
      fireEvent.change(getByTestId("exclusion-where"), { target: { value: "deleted_at IS NULL" } });
      expect(ex().where).toBe("deleted_at IS NULL");
      fireEvent.change(getByTestId("exclusion-element-0-operator"), { target: { value: "<>" } });
      expect(ex().elements[0].operator).toBe("<>");
      fireEvent.click(getByTestId("exclusion-add-element"));
      expect(ex().elements).toHaveLength(3);
      fireEvent.click(container.querySelector<HTMLButtonElement>('[aria-label="3 つ目の要素を消す"]')!);
      expect(ex().elements).toHaveLength(2);
      // 完了で閉じると、一覧に要約が出る
      fireEvent.click(container.querySelector<HTMLButtonElement>(".constraint-editor-footer .tbl-btn-primary")!);
      expect(queryByTestId("exclusion-editor")).toBeNull();
      expect(container.querySelector(".constraint-kind-badge--exclusion")?.textContent).toBe("EXCLUDE");
      expect(container.textContent).toContain("USING gist (target_id WITH <>, daterange(valid_from, valid_to, '[]') WITH &&) WHERE deleted_at IS NULL");
      // 消せる
      fireEvent.click(container.querySelector<HTMLButtonElement>(".constraint-row .tbl-btn.danger")!);
      expect(last!.constraints ?? []).toEqual([]);
    });
    it("空の要素を足したまま閉じると、空の要素だけを外し、制約は残す。時刻の列なら tsrange で期間を作る", () => {
      let last: Table | null = null;
      const withTs = makeTable({ columns: [
        { id: "c2", physicalName: "room_id", name: "部屋", dataType: "BIGINT" },
        { id: "c3", physicalName: "starts_at", name: "開始", dataType: "TIMESTAMP" },
        { id: "c4", physicalName: "ends_at", name: "終了", dataType: "TIMESTAMP" },
      ] });
      function H2() {
        const [t, setT] = useState<Table>(() => JSON.parse(JSON.stringify(withTs)) as Table);
        return <ConstraintsTab table={t} allTables={[t]} update={(fn) => setT((cur) => { const next = JSON.parse(JSON.stringify(cur)) as Table; fn(next); last = next; return next; })} />;
      }
      const { getByTestId, container } = render(<H2 />);
      fireEvent.click(container.querySelector<HTMLButtonElement>(".constraints-toolbar .tbl-btn-primary")!);
      fireEvent.click(getByTestId("constraint-add-exclusion"));
      fireEvent.change(getByTestId("exclusion-preset-target"), { target: { value: "c2" } });
      fireEvent.change(getByTestId("exclusion-preset-from"), { target: { value: "c3" } });
      fireEvent.change(getByTestId("exclusion-preset-to"), { target: { value: "c4" } });
      fireEvent.click(getByTestId("exclusion-preset-apply"));
      fireEvent.click(getByTestId("exclusion-add-element"));
      fireEvent.click(container.querySelector<HTMLButtonElement>(".constraint-editor-footer .tbl-btn-primary")!);
      const ex = last!.constraints!.find((c) => c.kind === "exclusion") as Extract<Constraint, { kind: "exclusion" }>;
      expect(ex.elements).toEqual([{ columnId: "c2", operator: "=" }, { expression: "tsrange(starts_at, ends_at, '[]')", operator: "&&" }]);
    });
    it("要素の無いまま閉じると、足した制約を消す (ほかの制約と同じ)", () => {
      let last: Table | null = null;
      const { getByTestId, container } = render(<Harness onChange={(t) => { last = t; }} />);
      fireEvent.click(container.querySelector<HTMLButtonElement>(".constraints-toolbar .tbl-btn-primary")!);
      fireEvent.click(getByTestId("constraint-add-exclusion"));
      fireEvent.click(container.querySelector<HTMLButtonElement>(".constraint-editor-footer .tbl-btn-primary")!);
      expect(last!.constraints ?? []).toEqual([]);
    });
  });
});
