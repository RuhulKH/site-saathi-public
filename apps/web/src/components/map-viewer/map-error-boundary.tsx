"use client";

import { Component, type ReactNode } from "react";

type Props = { children: ReactNode; onFail: () => void };

/**
 * Catches a failure while drawing the map, so Plots falls back to the List with a notice instead of
 * losing the whole screen (spec 0009, "Empty and error states"). The screen decides what shows.
 */
export class MapErrorBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch() {
    this.props.onFail();
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
