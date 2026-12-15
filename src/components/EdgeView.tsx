import { BezierEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { Trash2 } from 'lucide-react';
import { useStore } from '../store';

/** Remove one connection (one undo step). */
export function deleteEdge(id: string) {
  const s = useStore.getState();
  if (s.readOnly) return;
  s.checkpoint();
  s.setEdges((es) => es.filter((e) => e.id !== id));
}

/**
 * A connection between cards. Clicking or tapping it selects it, and a delete button appears on
 * it, so it can be removed on a phone too (no Delete key there).
 */
export function EdgeView(props: EdgeProps) {
  const readOnly = useStore((s) => s.readOnly);
  const [, x, y] = getBezierPath(props);
  return (
    <>
      <BezierEdge {...props} />
      {props.selected && !readOnly && (
        <EdgeLabelRenderer>
          <button
            className="edge-delete nodrag nopan"
            title="Delete connection"
            aria-label="Delete connection"
            // A label sits on the middle of the line: the button goes just below it.
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y + (props.label ? 26 : 0)}px)` }}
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
