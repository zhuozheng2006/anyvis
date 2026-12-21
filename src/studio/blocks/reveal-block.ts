import * as Blockly from 'blockly/core';

/** Navigate without creating a Blockly edit. On tall containers the midpoint
 * is deep inside the body, so keep the heading near the top of the viewport. */
export async function revealBlock(
  ws: Blockly.WorkspaceSvg, id: string, details: boolean, isCurrent: () => boolean,
): Promise<void> {
  const target = ws.getBlockById(id);
  if (!target || !isCurrent()) return;
  let expanded = false;
  Blockly.Events.disable();
  try {
    for (let block: Blockly.BlockSvg | null = target; block; block = block.getSurroundParent()) {
      if (block.isCollapsed()) { block.setCollapsed(false); expanded = true; }
    }
    if (details && target.getField('__details')) target.setFieldValue('expanded', '__details');
  } finally { Blockly.Events.enable(); }

  // Children restored under a folded parent may have no measured SVG paths.
  if (expanded) ws.render();
  await Blockly.renderManagement.finishQueuedRenders();
  if (!isCurrent() || ws.getBlockById(id) !== target) return;
  // The caller already selected this action. A queued Blockly SELECTED event
  // could otherwise supersede the user's next timeline or object selection.
  Blockly.Events.disable();
  try { Blockly.getFocusManager().focusNode(target); }
  finally { Blockly.Events.enable(); }
  ws.highlightBlock(id);
  const { viewWidth, viewHeight } = ws.getMetrics();
  const { x, y } = target.getRelativeToSurfaceXY();
  const offset = (size: number, viewport: number) =>
    size * ws.scale > viewport ? 16 : (viewport - size * ws.scale) / 2;
  ws.scroll(offset(target.width, viewWidth) - x * ws.scale, offset(target.height, viewHeight) - y * ws.scale);
}
