"use client";
import { Overlay, type OverlayProps } from "./Overlay";
export function Popover(props: OverlayProps) {
  return <Overlay {...props} kind="popover" />;
}
