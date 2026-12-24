"use client";
import { Overlay, type OverlayProps } from "./Overlay";
export function Drawer(props: OverlayProps) {
  return <Overlay {...props} kind="drawer" />;
}
