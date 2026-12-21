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

interface RowFlight {
  to: number;
  done: Promise<unknown>;
}

/**
 * Extra points past a slot boundary before the other rows move the other way.
 * Stops the boundary from flickering under the pointer.
 */
const REORDER_SWITCH_SLACK = 4;

/** Native pan tracking and keyboard moves for a keyed vertical list. */
export function createVerticalReorder(options: VerticalReorderOptions) {
  const dragging = signal<string | null>(null);
  const moving = signal(false);
  const offsets = new Map<string, AnimatedValue>();
  const slots = new Map<string, RowSlot>();
  const flights = new Map<string, RowFlight>();
  let gestureOriginY = 0;
  let previewIndex = -1;
  const enabled = () => !options.disabled() && !moving() && options.order().length > 1;

  const offset = (id: string): AnimatedValue => {
    let value = offsets.get(id);
    if (!value) {
      value = createAnimatedValue(0);
      offsets.set(id, value);
    }
    return value;
  };

  const animate = (id: string, to: number, force = false): Promise<unknown> => {
    const current = flights.get(id);
    if (!force && current?.to === to) return current.done;
    // A row the gesture never moved is already at 0. Timing it again holds the list.
    if (!force && to === 0 && current === undefined) return Promise.resolve();
    const value = offset(id);
    let done: Promise<unknown>;
    if (reduceMotion()) {
      value.set(to);
      done = Promise.resolve();
    } else {
      done = value.timing(to, motion.reorderSettle);
    }
    flights.set(id, { to, done });
    return done;
  };

  const moved = (order: readonly string[], index: number, target: number) => {
    const next = [...order];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    return next;
  };

  const closestSlot = (id: string, delta: number, order: readonly string[]) => {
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

  const nearestSlot = (id: string, delta: number, order: readonly string[], current: number) => {
    const absolute = closestSlot(id, delta, order);
    if (absolute < 0 || current < 0 || absolute === current) return absolute;
    const slot = slots.get(id);
    const currentSlot = slots.get(order[current] ?? "");
    const nextSlot = slots.get(order[absolute] ?? "");
    if (!slot || !currentSlot || !nextSlot) return absolute;
    const center = slot.top + slot.height / 2 + delta;
    const currentDistance = Math.abs(currentSlot.top + currentSlot.height / 2 - center);
    const nextDistance = Math.abs(nextSlot.top + nextSlot.height / 2 - center);
    if (nextDistance + REORDER_SWITCH_SLACK > currentDistance) return current;
    return absolute;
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

  // The dragged row follows the pointer. The others slide into the order its center has reached.
  const previewToward = (id: string, delta: number) => {
    if (dragging() !== id || moving()) return;
    const order = options.order();
    const from = order.indexOf(id);
    if (from < 0) return;
    const target = nearestSlot(id, delta, order, previewIndex);
    if (target < 0 || target === previewIndex) return;
    previewIndex = target;
    const next = target === from ? order : moved(order, from, target);
    const tops = targetTops(order, next);
    for (const row of order) {
      if (row === id) continue;
      const fromSlot = slots.get(row);
      const targetTop = tops?.get(row);
      if (!fromSlot || targetTop === undefined) continue;
      void animate(row, targetTop - fromSlot.top);
    }
  };

  const clearOffsets = (rows: readonly string[]) => {
    for (const row of rows) {
      offsets.get(row)?.set(0);
      flights.delete(row);
    }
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
      flights.delete(id);
    },
    start: (id: string, originY: number) => {
      if (!enabled() || dragging() !== null) return;
      options.beforeMove?.();
      gestureOriginY = originY;
      previewIndex = options.order().indexOf(id);
      dragging.set(id);
    },
    /** `pageY` is the pointer in the surface, as a touch or mouse event reports it. */
    track: (id: string, pageY: number) => {
      previewToward(id, pageY - gestureOriginY);
    },
    end: async (id: string, event: PanEvent) => {
      const held = previewIndex;
      previewIndex = -1;
      if (dragging() !== id) {
        if (offsets.has(id)) await animate(id, 0, true);
        return;
      }
      moving.set(true);
      try {
        const order = options.order();
        const from = order.indexOf(id);
        const delta = event.value?.y ?? event.translation.y;
        const target = nearestSlot(id, delta, order, held >= 0 ? held : from);
        if (event.cancelled || from < 0 || target < 0 || from === target) {
          await Promise.all(order.map((row) => animate(row, 0, row === id)));
          return;
        }
        const next = moved(order, from, target);
        const tops = targetTops(order, next);
        await Promise.all(
          next.map((row) => {
            const fromSlot = slots.get(row);
            const targetTop = tops?.get(row);
            if (!fromSlot || targetTop === undefined || fromSlot.top === targetTop) return;
            return animate(row, targetTop - fromSlot.top, row === id);
          }),
        );
        if (await options.commit(id, target, next)) {
          clearOffsets(next);
        } else {
          await Promise.all(next.map((row) => animate(row, 0, true)));
        }
      } finally {
        dragging.set(null);
        moving.set(false);
        previewIndex = -1;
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
