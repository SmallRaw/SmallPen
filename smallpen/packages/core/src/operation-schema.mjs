import { SMALLPEN_FORMAT_CAPABILITIES } from "./capabilities.mjs";

const field = (type, description, extra = {}) => ({ description, required: false, type, ...extra });
const required = (type, description, extra = {}) => ({ ...field(type, description, extra), required: true });
const op = (purpose, pkg, fields, inverse, example, extra = {}) => ({ purpose, package: pkg, fields, inverse, example, ...extra });

const SCREEN_ID = required("string", "Screen id (scr_...)", { prefix: "scr_" });
const PRESENTATION_ID = required("string", "Presentation id (pres_...)", { prefix: "pres_" });
const BASE_PRESENTATION_ID = field("string", "Presentation id (pres_...); defaults to the Screen's Base Presentation", { prefix: "pres_" });
const NODE_ID = required("string", "Node id (node_...)", { prefix: "node_" });
const COMPONENT_ID = required("string", "Component id (cmp_...)", { prefix: "cmp_" });
const PARENT_ID = required("string|null", "Parent node id, or null for a Presentation root");
const INDEX = field("integer|null", "Position in the parent's stored children (Penpot layer order: a row or column lays out the last stored child first, so index 0 is the last one read); default: last");
const NODE_CHANGES = required("object", "Mutable node fields to set; null clears an optional field. id, type and children are structural and cannot be changed here. See: smallpen schema node");
const ASSET_REFERENCE = "{packageId:pkg_..., assetId:...}";

export const OPERATION_SCHEMAS = Object.freeze({
  "add-presentation": op(
    "Add another Presentation (for example a tablet layout) to a Screen",
    "product",
    {
      screenId: SCREEN_ID,
      presentation: required("object", "Presentation; see: smallpen schema presentation"),
      index: INDEX,
      basePresentationId: field("string", "Make this Presentation id the Screen's Base Presentation"),
    },
    "delete-presentation",
    {
      presentation: {
        id: "pres_home_tablet", interactions: [], name: "tablet",
        nodes: { node_home_tablet_root: { children: [], height: 1024, id: "node_home_tablet_root", name: "Home", type: "FRAME", width: 768, x: 0, y: 0 } },
        platform: "tablet", rootId: "node_home_tablet_root", viewport: { height: 1024, width: 768 },
      },
      screenId: "scr_home", type: "add-presentation",
    },
  ),
  "add-presentation-node": op(
    "Add one node (and only that node) under a parent; x/y are relative to the parent",
    "product",
    { screenId: SCREEN_ID, presentationId: PRESENTATION_ID, parentId: PARENT_ID, node: required("object", "Node; see: smallpen schema node"), index: INDEX },
    "delete-presentation-node",
    {
      node: { children: [], height: 32, id: "node_title", name: "Title", text: "Tasks", textStyle: { fontSize: 24, fontWeight: 700 }, type: "TEXT", width: 312, x: 24, y: 48 },
      parentId: "node_home_root", presentationId: "pres_home_mobile", screenId: "scr_home", type: "add-presentation-node",
    },
  ),
  "clear-instance-override": op(
    "Remove one override from an Instance node",
    "product",
    { screenId: SCREEN_ID, presentationId: BASE_PRESENTATION_ID, nodeId: NODE_ID, overridePath: required("string", "<sourceNodeId>:<field>; see: smallpen schema instance") },
    "set-instance-override",
    { nodeId: "node_add_button", overridePath: "node_button_label:text", screenId: "scr_home", type: "clear-instance-override" },
  ),
  "delete-component-set": op(
    "Delete a Component Set (fails while a Product still uses it)",
    "foundation",
    { componentId: COMPONENT_ID },
    "restore-canonical-entry",
    { componentId: "cmp_button", type: "delete-component-set" },
  ),
  "delete-screen": op(
    "Delete a Screen and all its Presentations",
    "product",
    { screenId: SCREEN_ID },
    "restore-canonical-entry + set-default-screen",
    { screenId: "scr_settings", type: "delete-screen" },
  ),
  "delete-presentation": op(
    "Delete a Presentation (a Screen keeps at least one)",
    "product",
    { screenId: SCREEN_ID, presentationId: PRESENTATION_ID, basePresentationId: field("string", "Base Presentation to restore (used by inverse batches)") },
    "add-presentation",
    { presentationId: "pres_home_tablet", screenId: "scr_home", type: "delete-presentation" },
  ),
  "delete-presentation-node": op(
    "Delete a node and its whole subtree",
    "product",
    { screenId: SCREEN_ID, presentationId: PRESENTATION_ID, nodeId: NODE_ID },
    "add-presentation-node (one per deleted node)",
    { nodeId: "node_add_button", presentationId: "pres_home_mobile", screenId: "scr_home", type: "delete-presentation-node" },
  ),
  "move-presentation": op(
    "Reorder the Presentations of a Screen",
    "product",
    { screenId: SCREEN_ID, presentationId: PRESENTATION_ID, index: INDEX },
    "move-presentation",
    { index: 0, presentationId: "pres_home_tablet", screenId: "scr_home", type: "move-presentation" },
  ),
  "move-presentation-nodes": op(
    "Move nodes to another parent or position inside one Presentation",
    "product",
    { screenId: SCREEN_ID, presentationId: PRESENTATION_ID, nodeIds: required("array", "Node ids to move, in order"), parentId: PARENT_ID, index: INDEX },
    "move-presentation-nodes",
    { index: 0, nodeIds: ["node_add_button"], parentId: "node_home_root", presentationId: "pres_home_mobile", screenId: "scr_home", type: "move-presentation-nodes" },
  ),
  "put-component-set": op(
    "Create or replace a whole Component Set (axes plus variants); put shared components in the Foundation",
    "foundation",
    {
      componentSet: required("object", "Component Set; see: smallpen schema component-set"),
      entry: field("string", "Components entry to create when none exists; default components/components.json"),
      index: field("integer|null", "Position of a new Component Set in its entry; default: last"),
    },
    "restore-canonical-entry",
    {
      componentSet: {
        axes: [{ domain: ["primary", "secondary"], id: "axis_style", name: "Style", role: "configuration" }],
        id: "cmp_button", name: "Button",
        variants: [{
          id: "var_button_primary",
          nodes: {
            node_button_label: { children: [], height: 20, id: "node_button_label", name: "Label", text: "Button", textStyle: { fontSize: 14, fontWeight: 600, textAlign: "center" }, type: "TEXT", width: 120, x: 0, y: 10 },
            node_button_root: {
              children: ["node_button_label"], cornerRadius: 8, fills: [{ color: "#6750a4", type: "solid" }],
              height: 40, id: "node_button_root", name: "Button",
              tokenBindings: { cornerRadius: { assetId: "tok_radius_md", packageId: "pkg_acme" }, fill: { assetId: "tok_color_brand", packageId: "pkg_acme" } },
              type: "COMPONENT", width: 120, x: 0, y: 0,
            },
          },
          rootId: "node_button_root", selection: { axis_style: "primary" },
        }],
        visibility: "public",
      },
      type: "put-component-set",
    },
  ),
  "repair-reference": op(
    "Retarget or remove one reference; smallpen repair prints the exact referencePath",
    "product",
    {
      action: required("string", "What to do with the reference", { values: ["retarget-reference", "remove-dependent-usage"] }),
      referencePath: required("string", "<entry>.<json path>, for example screens/first-design.json.presentations[0].nodes.node_home_root.tokenBindings.fill"),
      replacement: field("object", `New target ${ASSET_REFERENCE}; required for retarget-reference`),
    },
    "restore-canonical-entry",
    {
      action: "retarget-reference",
      referencePath: "screens/first-design.json.presentations[0].nodes.node_home_root.tokenBindings.fill",
      replacement: { assetId: "tok_color_brand", packageId: "pkg_acme" },
      type: "repair-reference",
    },
  ),
  "reorder-presentation-children": op(
    "Set the full child order of one parent",
    "product",
    { screenId: SCREEN_ID, presentationId: PRESENTATION_ID, parentId: PARENT_ID, childIds: required("array", "Every current child id exactly once, in the new order") },
    "reorder-presentation-children",
    { childIds: ["node_title", "node_add_button"], parentId: "node_home_root", presentationId: "pres_home_mobile", screenId: "scr_home", type: "reorder-presentation-children" },
  ),
  "replace-asset-library": op(
    "Replace the whole local Asset Library (colors, fonts, media, typographies)",
    "product",
    { library: required("object|null", "{id:alib_..., colors, fonts, media, typographies} or null to remove it"), entry: field("string", "Entry to create; default assets/assets.json") },
    "replace-asset-library",
    { library: { colors: [{ id: "color_brand", name: "Brand", paint: { color: "#6750a4", type: "solid" }, path: "" }], fonts: [], id: "alib_product", media: [], typographies: [] }, type: "replace-asset-library" },
  ),
  "replace-token-library": op(
    "Replace the whole Penpot-format Token Library (sets and themes) of a Package",
    "foundation",
    {
      library: required("object|null", "{id:tlib_..., sets:[{id:tset_..., name, description, tokens:[{id, name, type, value, description}]}], themes:[{id:theme_..., group, name, setIds, description, externalId, isSource}], activeThemeIds, activeSetIds} or null"),
      entry: field("string", "Entry to create; default tokens/tokens.json"),
      index: INDEX,
    },
    "replace-token-library",
    {
      library: {
        activeSetIds: ["tset_base"], activeThemeIds: ["theme_theme_light"], id: "tlib_acme",
        sets: [
          {
            description: "", id: "tset_base", name: "base",
            tokens: [
              { description: "", id: "tok_color_brand", name: "color.brand", type: "color", value: "#6750a4" },
              { description: "", id: "tok_spacing_md", name: "spacing.md", type: "spacing", value: 8 },
              { description: "", id: "tok_radius_md", name: "radius.md", type: "border-radius", value: 8 },
            ],
          },
          { description: "", id: "tset_theme_light", name: "theme/light", tokens: [] },
          { description: "", id: "tset_theme_dark", name: "theme/dark", tokens: [{ description: "", id: "tok_color_brand_dark", name: "color.brand", type: "color", value: "#d0bcff" }] },
        ],
        themes: [
          { description: "", externalId: "", group: "Theme", id: "theme_theme_light", isSource: false, name: "Light", setIds: ["tset_base", "tset_theme_light"] },
          { description: "", externalId: "", group: "Theme", id: "theme_theme_dark", isSource: false, name: "Dark", setIds: ["tset_base", "tset_theme_dark"] },
        ],
      },
      type: "replace-token-library",
    },
  ),
  "restore-canonical-entry": op(
    "Write or delete one whole Canonical entry; inverse batches use it, prefer typed operations",
    "any",
    {
      kind: required("string", "Entry kind", { values: SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.entryKinds }),
      entry: required("string", "Entry path"),
      value: required("object|null", "Whole entry value, or null to delete it"),
      index: INDEX,
    },
    "restore-canonical-entry",
    { entry: "tokens/tokens.json", kind: "tokens", type: "restore-canonical-entry", value: null },
  ),
  "select-instance-variant": op(
    "Switch an Instance node to another variant",
    "product",
    { screenId: SCREEN_ID, presentationId: BASE_PRESENTATION_ID, nodeId: NODE_ID, selection: required("object", "{axisId: value} for every Axis of the Component Set") },
    "restore-canonical-entry",
    { nodeId: "node_add_button", screenId: "scr_home", selection: { axis_style: "secondary" }, type: "select-instance-variant" },
  ),
  "put-canvases": op(
    "Store which pages sit on which canvas and in what order; null returns to canvases by business module",
    "product",
    { canvases: field("array", "[{id: cnv_..., name, screens: [screen ids in order]}], every canvas in order; omit to return to canvases by business module") },
    "put-canvases",
    { canvases: [{ id: "cnv_settings", name: "Settings", screens: ["scr_settings"] }], type: "put-canvases" },
  ),
  "set-copy-source": op(
    "Link a local copy to its main shape, or omit the source to detach it",
    "product",
    { nodeId: NODE_ID, screenId: SCREEN_ID, presentationId: PRESENTATION_ID,
      componentId: field("string", "Component id on the copy root"), sourceNodeId: field("string", "Original shape id") },
    "set-copy-source",
    { nodeId: "node_copy", screenId: "scr_home", presentationId: "pres_home", type: "set-copy-source" },
  ),
  "set-page-component": op(
    "Make a page frame a local main component or omit component to detach the main",
    "product",
    { componentId: COMPONENT_ID, component: field("object", "Main frame location, name, path and optional annotation") },
    "set-page-component",
    { componentId: "cmp_card", component: { name: "Card", path: "", mainNodeId: "node_card", screenId: "scr_home", presentationId: "pres_home" }, type: "set-page-component" },
  ),
  "set-base-font-size": op(
    "Set the document base font size used for rem units, or omit it to restore the default",
    "product",
    { baseFontSize: field("string", "Base font size, for example 16px") },
    "set-base-font-size",
    { baseFontSize: "16px", type: "set-base-font-size" },
  ),
  "set-default-screen": op(
    "Choose the Screen that reads and renders use by default",
    "product",
    { screenId: field("string", "Screen id; omit to clear the default", { prefix: "scr_" }) },
    "set-default-screen",
    { screenId: "scr_settings", type: "set-default-screen" },
  ),
  "set-active-token-themes": op(
    "Store the active token themes (the whole selection, one theme per group)",
    "any",
    { themePaths: required("array", "Unique \"<group>/<name>\" theme paths; reads take --theme GROUP/NAME without writing") },
    "restore-canonical-entry",
    { themePaths: ["Theme/Dark"], type: "set-active-token-themes" },
  ),
  "set-instance-override": op(
    "Override one field of one node inside an Instance without changing the shared component",
    "product",
    {
      screenId: SCREEN_ID, presentationId: BASE_PRESENTATION_ID,
      nodeId: required("string", "The INSTANCE node id", { prefix: "node_" }),
      overridePath: required("string", "<sourceNodeId>:<field>, or <nestedInstanceId>__<sourceNodeId>:<field>"),
      value: required("any", "New value for the field"),
    },
    "clear-instance-override or set-instance-override",
    { nodeId: "node_add_button", overridePath: "node_button_label:text", screenId: "scr_home", type: "set-instance-override", value: "Add task" },
  ),
  "set-token-value": op(
    "Change the base value of one Token (tokenId preferred, or path)",
    "foundation",
    {
      tokenId: field("string", "Token id (tok_...)", { prefix: "tok_" }),
      path: field("string", "Token path, when tokenId is not given"),
      value: required("any", "New value; must match the Token type (smallpen schema token-types)"),
      filePath: field("string", "Accepted for compatibility and ignored"),
    },
    "restore-canonical-entry",
    { tokenId: "tok_color_brand", type: "set-token-value", value: "#7f67be" },
    { oneOf: [["tokenId", "path"]] },
  ),
  "update-component-node": op(
    "Change fields of one node inside one Component variant",
    "foundation",
    {
      componentId: COMPONENT_ID,
      variantId: required("string", "Variant id (var_...)", { prefix: "var_" }),
      nodeId: NODE_ID,
      changes: { ...NODE_CHANGES, description: `${NODE_CHANGES.description}. To change children, read the complete Component Set and replace it with put-component-set.` },
      unset: field("array", "Field names to remove"),
    },
    "restore-canonical-entry",
    { changes: { textStyle: { fontSize: 14, fontWeight: 600, textAlign: "center" } }, componentId: "cmp_button", nodeId: "node_button_label", type: "update-component-node", variantId: "var_button_secondary" },
  ),
  "update-presentation": op(
    "Change Presentation fields: name, viewport, background, pixel grid, or prototypeFlows",
    "product",
    { screenId: SCREEN_ID, presentationId: PRESENTATION_ID, changes: required("object", "Presentation fields to set; see: smallpen schema presentation") },
    "update-presentation",
    { changes: { name: "Mobile", viewport: { height: 640, width: 360 } }, presentationId: "pres_home_mobile", screenId: "scr_home", type: "update-presentation" },
  ),
  "update-presentation-node": op(
    "Change fields of one node (resize the root to resize the rendered screen)",
    "product",
    { screenId: SCREEN_ID, presentationId: PRESENTATION_ID, nodeId: NODE_ID, changes: NODE_CHANGES },
    "update-presentation-node",
    { changes: { height: 640, width: 360 }, nodeId: "node_home_root", presentationId: "pres_home_mobile", screenId: "scr_home", type: "update-presentation-node" },
  ),
});
