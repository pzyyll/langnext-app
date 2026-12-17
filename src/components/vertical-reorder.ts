import { createAnimatedValue, reduceMotion, signal, type AnimatedValue, type PanEvent } from "nsh";
import { motion } from "./motion";

interface VerticalReorderOptions {
  order: () => readonly string[];
  disabled: () => boolean;
  beforeMove?: () => void;
  commit: (id: string, target: number, next: string[]) => Promise<boolean>;
}

interface RowSlot {
  top: number;
  height: number;
}

/** Native pan tracking and keyboard moves for a keyed vertical list. */
export function createVerticalReorder(options: VerticalReorderOptions) {
  const dragging = signal<string | null>(null);
  const moving = signal(false);
  const offsets = new Map<string, AnimatedValue>();
  const slots = new Map<string, RowSlot>();
  const enabled = () => !options.disabled() && !moving() && options.order().length > 1;

  const offset = (id: string): AnimatedValue => {
    let value = offsets.get(id);
    if (!value) {
      value = createAnimatedValue(0);
      offsets.set(id, value);
    }
    return value;
  };

  const animate = (id: string, to: number): Promise<unknown> => {
    if (reduceMotion()) {
      offset(id).set(to);
      return Promise.resolve();
    }
    return offset(id).timing(to, motion.reorderSettle);
  };

  const moved = (order: readonly string[], index: number, target: number) => {
    const next = [...order];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    return next;
  };

  const nearestSlot = (id: string, delta: number, order: readonly string[]) => {
    const slot = slots.get(id);
    if (!slot) return -1;
    const center = slot.top + slot.height / 2 + delta;
    let target = -1;
    let nearest = Number.POSITIVE_INFINITY;
    order.forEach((row, index) => {
      const other = slots.get(row);
      if (!other) return;
      const distance = Math.abs(other.top + other.height / 2 - center);
      if (distance < nearest) {
        target = index;
        nearest = distance;
      }
    });
    return target;
  };

  const targetTops = (
    order: readonly string[],
    next: readonly string[],
  ): Map<string, number> | null => {
    if (order.length < 2) return null;
    const first = slots.get(order[0]!);
    const second = slots.get(order[1]!);
    if (!first || !second) return null;
    const gap = Math.max(0, second.top - (first.top + first.height));
    const tops = new Map<string, number>();
    let cursor = first.top;
    for (const row of next) {
      const slot = slots.get(row);
      if (!slot) return null;
      tops.set(row, cursor);
      cursor += slot.height + gap;
    }
    return tops;
  };

  return {
    dragging,
    moving,
    canDrag: enabled,
    offset,
    setSlot: (id: string, top: number, height: number) => slots.set(id, { top, height }),
    forget: (id: string) => {
      slots.delete(id);
      offsets.delete(id);
    },
    start: (id: string) => {
      if (!enabled() || dragging() !== null) return;
      options.beforeMove?.();
      dragging.set(id);
    },
    end: async (id: string, event: PanEvent) => {
      if (dragging() !== id) {
        if (offsets.has(id)) await animate(id, 0);
        return;
      }
      moving.set(true);
      try {
        const order = options.order();
        const from = order.indexOf(id);
        const target = nearestSlot(id, event.value?.y ?? event.translation.y, order);
        if (event.cancelled || from < 0 || target < 0 || from === target) {
          await animate(id, 0);
          return;
        }
        const next = moved(order, from, target);
        const tops = targetTops(order, next);
        await Promise.all(
          next.map((row, index) => {
            const fromSlot = slots.get(row);
            const targetTop = tops?.get(row) ?? slots.get(order[index]!)?.top;
            if (!fromSlot || targetTop === undefined || fromSlot.top === targetTop) return;
            return animate(row, targetTop - fromSlot.top);
          }),
        );
        if (await options.commit(id, target, next)) {
          for (const row of next) offsets.get(row)?.set(0);
        } else {
          await Promise.all(next.map((row) => animate(row, 0)));
        }
      } finally {
        dragging.set(null);
        moving.set(false);
      }
    },
    moveBy: async (id: string, delta: number): Promise<boolean> => {
      if (!enabled() || dragging() !== null) return false;
      const order = options.order();
      const from = order.indexOf(id);
      const target = from + delta;
      if (from < 0 || target < 0 || target >= order.length) return false;
      options.beforeMove?.();
      moving.set(true);
      try {
        return await options.commit(id, target, moved(order, from, target));
      } finally {
        moving.set(false);
      }
    },
  };
}
