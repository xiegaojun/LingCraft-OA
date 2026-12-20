<script setup lang="ts">
import { computed, useAttrs, useSlots } from 'vue';

/**
 * 表格布局节点（fcTable，规则 type=fcTable）：按 props.rule（row/col/layout）渲染带 colspan/rowspan 的网格，
 * 子规则按 slot「行:列」落入对应单元格（与 @form-create/designer 表格布局运行时行为一致）。
 */
defineOptions({ name: 'RuntimeFcTableNode', inheritAttrs: false });

interface TableRule {
  row?: number;
  col?: number;
  layout?: Array<{ top: number; left: number; row?: number; col?: number }>;
}

interface LatticeCell {
  rowspan: number;
  colspan: number;
  slot: string[];
  show: boolean;
  layout?: { top: number; left: number; row?: number; col?: number };
}

const props = withDefaults(
  defineProps<{
    rule?: TableRule;
    mini?: boolean;
    border?: boolean;
    formStyle?: boolean;
    borderWidth?: string;
    borderColor?: string;
    formCreateInject?: unknown;
  }>(),
  {
    rule: () => ({ row: 1, col: 1, layout: [] }),
    mini: false,
    border: true,
    formStyle: false,
    borderWidth: '',
    borderColor: '',
  },
);

const attrs = useAttrs();
const slots = useSlots();
const testId = computed(() => (typeof attrs['data-testid'] === 'string' ? attrs['data-testid'] : 'runtime-table'));
/** 规则契约旧转换/服务端派生使用 1 基槽位（1:1），设计器原生预览使用 0 基槽位（0:0）：按实际槽位键自动识别 */
const slotBase = computed<0 | 1>(() => {
  const keys = Object.keys(slots);
  if (keys.some((key) => key.startsWith('0:'))) return 0;
  return keys.some((key) => /^\d+:\d+$/.test(key)) ? 1 : 0;
});
function slotName(rowIndex: number, colIndex: number): string {
  const base = slotBase.value;
  return `${rowIndex + base}:${colIndex + base}`;
}
const normalizedRule = computed<Required<TableRule>>(() => {
  const raw = props.rule ?? {};
  const row = Number(raw.row) > 0 ? Number(raw.row) : 1;
  const col = Number(raw.col) > 0 ? Number(raw.col) : 1;
  const layout = Array.isArray(raw.layout) ? raw.layout.map((item) => ({ ...item })) : [];
  return { row, col, layout };
});
const lattice = computed<LatticeCell[][]>(() => {
  const rule = normalizedRule.value;
  const grid: LatticeCell[][] = [];
  for (let index = 0; index < rule.row; index += 1) {
    const row: LatticeCell[] = [];
    for (let idx = 0; idx < rule.col; idx += 1) {
      row.push({ rowspan: 1, colspan: 1, slot: [], show: true });
    }
    grid.push(row);
  }
  const layout = rule.layout ?? [];
  for (let i = layout.length - 1; i >= 0; i -= 1) {
    const item = layout[i];
    if (
      ((!item.row || item.row <= 0) && (!item.col || item.col <= 0)) ||
      !grid[item.top] ||
      !grid[item.top][item.left] ||
      !grid[item.top][item.left].show
    ) {
      layout.splice(i, 1);
    }
  }
  layout.forEach((item) => {
    const cell = grid[item.top]?.[item.left];
    if (!cell) return;
    cell.layout = item;
    let col = 1;
    let row = 1;
    if (item.col) {
      col = item.col + item.left > rule.col ? rule.col - item.left : item.col;
      cell.colspan = col;
    }
    if (item.row) {
      row = item.row + item.top > rule.row ? rule.row - item.top : item.row;
      cell.rowspan = row;
    }
    if (row && col) {
      for (let rowIndex = 0; rowIndex < row; rowIndex += 1) {
        const targetRow = grid[item.top + rowIndex];
        if (!targetRow) continue;
        for (let colIndex = 0; colIndex < col; colIndex += 1) {
          if (!colIndex && !rowIndex) continue;
          if (targetRow[item.left + colIndex]) {
            targetRow[item.left + colIndex].show = false;
          }
          cell.slot.push(`${item.top + rowIndex}:${item.left + colIndex}`);
        }
      }
    }
  });
  return grid;
});

const tableStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {};
  if (props.border === false) {
    style.border = '0 none';
  } else {
    if (props.borderColor) style.borderColor = props.borderColor;
    if (props.borderWidth) style.borderWidth = props.borderWidth;
  }
  return style;
});
</script>

<template>
  <div class="runtime-fc-table" :data-testid="testId">
    <div class="_fc-table" :class="{ 'is-mini': mini, 'is-table-form': formStyle }">
      <table border="1" cellspacing="0" cellpadding="0" :style="tableStyle">
        <tbody>
          <tr v-for="(row, rowIndex) in lattice" :key="rowIndex">
            <template v-for="(cell, colIndex) in row" :key="`${rowIndex}:${colIndex}`">
              <td
                v-if="cell.show"
                :colspan="cell.colspan"
                :rowspan="cell.rowspan"
                valign="top"
                :style="tableStyle"
              >
                <slot :name="slotName(rowIndex, colIndex)"></slot>
                <template v-for="extra in cell.slot" :key="extra">
                  <slot :name="extra"></slot>
                </template>
              </td>
            </template>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.runtime-fc-table {
  width: 100%;
  margin-bottom: 12px;
}

._fc-table {
  overflow: auto;
}

._fc-table > table {
  width: 100%;
  height: 100%;
  overflow: hidden;
  table-layout: fixed;
  border: 1px solid var(--lc-border);
  border-bottom: 0 none;
  border-right: 0 none;
  border-collapse: collapse;
}

._fc-table tr {
  min-height: 50px;
}

._fc-table td {
  padding: 5px;
  min-height: 50px;
  min-width: 80px;
  position: relative;
  box-sizing: border-box;
  overflow-wrap: break-word;
  overflow: hidden;
  border: 0 none;
  border-right: 1px solid var(--lc-border);
  border-bottom: 1px solid var(--lc-border);
  text-align: center;
  vertical-align: middle;
}

._fc-table.is-mini td {
  padding: 0;
  min-height: 12px;
}

._fc-table.is-table-form .el-form-item {
  margin-bottom: 1px;
}
</style>
