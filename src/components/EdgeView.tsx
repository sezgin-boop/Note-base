import {
  BezierEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useReactFlow,
  useStore as useFlow,
  type EdgeProps,
  type XYPosition,
} from '@xyflow/react';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useStore } from '../store';

/** Remove one connection (one undo step). */
export function deleteEdge(id: string) {
  const s = useStore.getState();
  if (s.readOnly) return;
  s.checkpoint();
  s.setEdges((es) => es.filter((e) => e.id !== id));
}

/**
 * A connection between cards. Clicking or tapping it selects it, and a delete button appears right
 * above the spot that was pressed (the middle of a long line can be off screen or behind a card),
 * so it can be removed on a phone too (no Delete key there).
 */
export function EdgeView(props: EdgeProps) {
  const readOnly = useStore((s) => s.readOnly);
  const [, midX, midY] = getBezierPath(props);
  const { screenToFlowPosition } = useReactFlow();
  const zoom = useFlow((s) => s.transform[2]);
  const [pressed, setPressed] = useState<XYPosition | null>(null);
  // Selected without a press on it: the middle of the line (below the label, if it has one).
  const { x, y } = pressed ?? { x: midX, y: midY };
  const lift = pressed ? -30 : props.label ? 26 : 0;
  return (
    <>
      <g onPointerDown={(e) => setPressed(screenToFlowPosition({ x: e.clientX, y: e.clientY }, { snapToGrid: false }))}>
        <BezierEdge {...props} />
      </g>
      {props.selected && !readOnly && (
        <EdgeLabelRenderer>
          <button
            className="edge-delete nodrag nopan"
            title="Delete connection"
            aria-label="Delete connection"
            // Scaled against the zoom, so it stays the same size on screen.
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y + lift / zoom}px) scale(${1 / zoom})` }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              deleteEdge(props.id);
            }}
          >
            <Trash2 size={14} />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
