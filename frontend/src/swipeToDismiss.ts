/** A flick up, left or right closes a banner; a tap or a downward drag does not. */
export function swipeDismisses(dx: number, dy: number, vx = 0, vy = 0): "up" | "left" | "right" | null {
  const horizontal = Math.abs(dx) > Math.abs(dy);
  if (horizontal && (Math.abs(dx) > 60 || (Math.abs(vx) > 0.5 && Math.abs(dx) > 20))) return dx < 0 ? "left" : "right";
  if (!horizontal && dy < 0 && (dy < -30 || (vy < -0.5 && dy < -10))) return "up";
  return null;
}
