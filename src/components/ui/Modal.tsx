"use client";
import { Overlay, type OverlayProps } from "./Overlay";
export function Modal(props: OverlayProps) {
  return <Overlay {...props} kind="modal" />;
}
