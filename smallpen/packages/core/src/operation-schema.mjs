// The documented shape of every canonical Operation. prepareOperationBatch
// checks each Operation against it before applying, and `smallpen schema`
// prints it, so the help and the validator cannot drift apart. Deeper value
// rules (node attributes, Token values, Component Sets) stay with the
// validators that own them.
import { SMALLPEN_FORMAT_CAPABILITIES } from "./capabilities.mjs";

function field(type, description, extra = {}) {
  return { description, required: false, type, ...extra };
}

function required(type, description, extra = {}) {
  return { ...field(type, description, extra), required: true };
}

const SCREEN_ID = required("string", "Screen id (scr_...)", { prefix: "scr_" });
const PRESENTATION_ID = required("string", "Presentation id (pres_...)", {
  prefix: "pres_",
});
const BASE_PRESENTATION_ID = field(
  "string",
  "Presentation id (pres_...); defaults to the Screen's Base Presentation",
  { prefix: "pres_" },
);
const NODE_ID = required("string", "Node id (node_...)", { prefix: "node_" });
const COMPONENT_ID = required("string", "Component id (cmp_...)", {
  prefix: "cmp_",
});
const PARENT_ID = required(
  "string|null",
  "Parent node id, or null for a Presentation root",
);
const INDEX = field("integer|null", "Position in the parent's stored children (Penpot layer order: a row or column lays out the last stored child first, so index 0 is the last one read); default: last");
const NODE_CHANGES = required(
  "object",
  "Mutable node fields to set; null clears an optional field. id, type and children are structural and cannot be changed here. See: smallpen schema node",
);
const ASSET_REFERENCE = "{packageId:pkg_..., assetId:...}";

// Each entry: purpose, the Package that normally owns the change, fields,
// the inverse an apply returns, and a minimal example. Examples use the
// workspace `smallpen init` creates for the project name "Acme" (see
// `smallpen schema batch`) and are applied in a test against such a
// workspace, so they stay valid.
export const OPERATION_SCHEMAS = Object.freeze({
  "add-component": {
    purpose:
      "Turn an unbound FRAME of a Presentation into a located Component (legacy form; prefer put-component-set)",
    package: "product",
    fields: {
      component: required(
        "object",
        "{id:cmp_..., name, path, screenId, presentationId, mainNodeId}",
      ),
      entry: field("string", "Entry path; default components/<id>.json"),
      index: INDEX,
    },
    inverse: "delete-component",
    example: {
      component: {
        id: "cmp_settings_panel",
        mainNodeId: "node_settings_root",
        name: "Settings panel",
        path: "",
        presentationId: "pres_settings_mobile",
        screenId: "scr_settings",
      },
      type: "add-component",
    },
  },
  "add-presentation": {
    purpose: "Add another Presentation (for example a tablet layout) to a Screen",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentation: required(
        "object",
        "Presentation; see: smallpen schema presentation",
      ),
      index: INDEX,
      basePresentationId: field(
        "string",
        "Make this Presentation id the Screen's Base Presentation",
      ),
    },
    inverse: "delete-presentation",
    example: {
      presentation: {
        id: "pres_home_tablet",
        interactions: [],
        name: "tablet",
        nodes: {
          node_home_tablet_root: {
            children: [],
            height: 1024,
            id: "node_home_tablet_root",
            name: "Home",
            type: "FRAME",
            width: 768,
            x: 0,
            y: 0,
          },
        },
        platform: "tablet",
        rootId: "node_home_tablet_root",
        viewport: { height: 1024, width: 768 },
      },
      screenId: "scr_home",
      type: "add-presentation",
    },
  },
  "add-presentation-node": {
    purpose:
      "Add one node (and only that node) under a parent; x/y are relative to the parent",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: PRESENTATION_ID,
      parentId: PARENT_ID,
      node: required("object", "Node; see: smallpen schema node"),
      index: INDEX,
    },
    inverse: "delete-presentation-node",
    example: {
      node: {
        children: [],
        height: 32,
        id: "node_title",
        name: "Title",
        text: "Tasks",
        textStyle: { fontSize: 24, fontWeight: 700 },
        type: "TEXT",
        width: 312,
        x: 24,
        y: 48,
      },
      parentId: "node_home_root",
      presentationId: "pres_home_mobile",
      screenId: "scr_home",
      type: "add-presentation-node",
    },
  },
  "clear-instance-override": {
    purpose: "Remove one override from an Instance node",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: BASE_PRESENTATION_ID,
      nodeId: NODE_ID,
      overridePath: required(
        "string",
        "<sourceNodeId>:<field>; see: smallpen schema instance",
      ),
    },
    inverse: "set-instance-override",
    example: {
      nodeId: "node_add_button",
      overridePath: "node_button_label:text",
      screenId: "scr_home",
      type: "clear-instance-override",
    },
  },
  "delete-component-set": {
    purpose: "Delete a Component Set (fails while a Product still uses it)",
    package: "foundation",
    fields: {
      componentId: COMPONENT_ID,
    },
    inverse: "restore-canonical-entry",
    example: { componentId: "cmp_button", type: "delete-component-set" },
  },
  "delete-screen": {
    purpose: "Delete a Screen and all its Presentations",
    package: "product",
    fields: { screenId: SCREEN_ID },
    inverse: "restore-canonical-entry + set-default-screen",
    example: { screenId: "scr_settings", type: "delete-screen" },
  },
  "delete-presentation": {
    purpose: "Delete a Presentation (a Screen keeps at least one)",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: PRESENTATION_ID,
      basePresentationId: field(
        "string",
        "Base Presentation to restore (used by inverse batches)",
      ),
    },
    inverse: "add-presentation",
    example: {
      presentationId: "pres_home_tablet",
      screenId: "scr_home",
      type: "delete-presentation",
    },
  },
  "delete-presentation-node": {
    purpose: "Delete a node and its whole subtree",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: PRESENTATION_ID,
      nodeId: NODE_ID,
    },
    inverse: "add-presentation-node (one per deleted node)",
    example: {
      nodeId: "node_add_button",
      presentationId: "pres_home_mobile",
      screenId: "scr_home",
      type: "delete-presentation-node",
    },
  },
  "delete-component": {
    purpose: "Unbind a located Component and turn its main node back into a FRAME",
    package: "product",
    fields: {
      componentId: required("string", "Located Component id (cmp_...)", {
        prefix: "cmp_",
      }),
    },
    inverse: "add-component",
    example: { componentId: "cmp_settings_panel", type: "delete-component" },
  },
  "move-presentation": {
    purpose: "Reorder the Presentations of a Screen",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: PRESENTATION_ID,
      index: INDEX,
    },
    inverse: "move-presentation",
    example: {
      index: 0,
      presentationId: "pres_home_tablet",
      screenId: "scr_home",
      type: "move-presentation",
    },
  },
  "move-presentation-nodes": {
    purpose: "Move nodes to another parent or position inside one Presentation",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: PRESENTATION_ID,
      nodeIds: required("array", "Node ids to move, in order"),
      parentId: PARENT_ID,
      index: INDEX,
    },
    inverse: "move-presentation-nodes",
    example: {
      index: 0,
      nodeIds: ["node_add_button"],
      parentId: "node_home_root",
      presentationId: "pres_home_mobile",
      screenId: "scr_home",
      type: "move-presentation-nodes",
    },
  },
  "put-component-set": {
    purpose:
      "Create or replace a whole Component Set (axes plus variants); put shared components in the Foundation",
    package: "foundation",
    fields: {
      componentSet: required(
        "object",
        "Component Set; see: smallpen schema component-set",
      ),
      entry: field(
        "string",
        "Components entry to create when none exists; default components/components.json",
      ),
      index: field(
        "integer|null",
        "Position of a new Component Set in its entry; default: last",
      ),
    },
    inverse: "restore-canonical-entry",
    example: {
      componentSet: {
        axes: [
          {
            domain: ["primary", "secondary"],
            id: "axis_style",
            name: "Style",
            role: "configuration",
          },
        ],
        id: "cmp_button",
        name: "Button",
        variants: [
          {
            id: "var_button_primary",
            nodes: {
              node_button_label: {
                children: [],
                height: 20,
                id: "node_button_label",
                name: "Label",
                text: "Button",
                textStyle: { fontSize: 14, fontWeight: 600, textAlign: "center" },
                type: "TEXT",
                width: 120,
                x: 0,
                y: 10,
              },
              node_button_root: {
                children: ["node_button_label"],
                cornerRadius: 8,
                fills: [{ color: "#6750a4", type: "solid" }],
                height: 40,
                id: "node_button_root",
                name: "Button",
                tokenBindings: {
                  cornerRadius: {
                    assetId: "tok_radius_md",
                    packageId: "pkg_acme",
                  },
                  fill: {
                    assetId: "tok_color_brand",
                    packageId: "pkg_acme",
                  },
                },
                type: "COMPONENT",
                width: 120,
                x: 0,
                y: 0,
              },
            },
            rootId: "node_button_root",
            selection: { axis_style: "primary" },
          },
        ],
        visibility: "public",
      },
      type: "put-component-set",
    },
  },
  "repair-reference": {
    purpose:
      "Retarget or remove one reference; smallpen repair prints the exact referencePath",
    package: "product",
    fields: {
      action: required("string", "What to do with the reference", {
        values: ["retarget-reference", "remove-dependent-usage"],
      }),
      referencePath: required(
        "string",
        "<entry>.<json path>, for example screens/first-design.json.presentations[0].nodes.node_home_root.tokenBindings.fill",
      ),
      replacement: field(
        "object",
        `New target ${ASSET_REFERENCE}; required for retarget-reference`,
      ),
    },
    inverse: "restore-canonical-entry",
    example: {
      action: "retarget-reference",
      referencePath:
        "screens/first-design.json.presentations[0].nodes.node_home_root.tokenBindings.fill",
      replacement: { assetId: "tok_color_brand", packageId: "pkg_acme" },
      type: "repair-reference",
    },
  },
  "reorder-presentation-children": {
    purpose: "Set the full child order of one parent",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: PRESENTATION_ID,
      parentId: PARENT_ID,
      childIds: required("array", "Every current child id exactly once, in the new order"),
    },
    inverse: "reorder-presentation-children",
    example: {
      childIds: ["node_title", "node_add_button"],
      parentId: "node_home_root",
      presentationId: "pres_home_mobile",
      screenId: "scr_home",
      type: "reorder-presentation-children",
    },
  },
  "replace-asset-library": {
    purpose: "Replace the whole local Asset Library (colors, fonts, media, typographies)",
    package: "product",
    fields: {
      library: required(
        "object|null",
        "{id:alib_..., colors, fonts, media, typographies} or null to remove it",
      ),
      entry: field("string", "Entry to create; default assets/assets.json"),
    },
    inverse: "replace-asset-library",
    example: {
      library: {
        colors: [
          {
            id: "color_brand",
            name: "Brand",
            paint: { color: "#6750a4", type: "solid" },
            path: "",
          },
        ],
        fonts: [],
        id: "alib_product",
        media: [],
        typographies: [],
      },
      type: "replace-asset-library",
    },
  },
  "replace-token-library": {
    purpose:
      "Replace the whole Penpot-format Token Library (sets and themes) of a Package",
    package: "foundation",
    fields: {
      library: required(
        "object|null",
        "{id:tlib_..., sets:[{id:tset_..., name, description, tokens:[{id, name, type, value, description}]}], themes:[{id:theme_..., group, name, setIds, description, externalId, isSource}], activeThemeIds, activeSetIds} or null",
      ),
      entry: field("string", "Entry to create; default tokens/tokens.json"),
      index: INDEX,
    },
    inverse: "replace-token-library",
    example: {
      library: {
        activeSetIds: ["tset_base"],
        activeThemeIds: ["theme_theme_light"],
        id: "tlib_acme",
        sets: [
          {
            description: "",
            id: "tset_base",
            name: "base",
            tokens: [
              { description: "", id: "tok_color_brand", name: "color.brand", type: "color", value: "#6750a4" },
              { description: "", id: "tok_spacing_md", name: "spacing.md", type: "spacing", value: 8 },
              { description: "", id: "tok_radius_md", name: "radius.md", type: "border-radius", value: 8 },
            ],
          },
          { description: "", id: "tset_theme_light", name: "theme/light", tokens: [] },
          {
            description: "",
            id: "tset_theme_dark",
            name: "theme/dark",
            tokens: [
              { description: "", id: "tok_color_brand_dark", name: "color.brand", type: "color", value: "#d0bcff" },
            ],
          },
        ],
        themes: [
          {
            description: "",
            externalId: "",
            group: "Theme",
            id: "theme_theme_light",
            isSource: false,
            name: "Light",
            setIds: ["tset_base", "tset_theme_light"],
          },
          {
            description: "",
            externalId: "",
            group: "Theme",
            id: "theme_theme_dark",
            isSource: false,
            name: "Dark",
            setIds: ["tset_base", "tset_theme_dark"],
          },
        ],
      },
      type: "replace-token-library",
    },
  },
  "restore-canonical-entry": {
    purpose:
      "Write or delete one whole Canonical entry; inverse batches use it, prefer typed operations",
    package: "any",
    fields: {
      kind: required("string", "Entry kind", {
        values: SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.entryKinds,
      }),
      entry: required("string", "Entry path"),
      value: required("object|null", "Whole entry value, or null to delete it"),
      index: INDEX,
    },
    inverse: "restore-canonical-entry",
    example: {
      entry: "tokens/tokens.json",
      kind: "tokens",
      type: "restore-canonical-entry",
      value: null,
    },
  },
  "select-instance-variant": {
    purpose: "Switch an Instance node to another variant",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: BASE_PRESENTATION_ID,
      nodeId: NODE_ID,
      selection: required("object", "{axisId: value} for every Axis of the Component Set"),
    },
    inverse: "restore-canonical-entry",
    example: {
      nodeId: "node_add_button",
      screenId: "scr_home",
      selection: { axis_style: "secondary" },
      type: "select-instance-variant",
    },
  },
  "put-canvases": {
    purpose: "Store which pages sit on which canvas and in what order; null returns to canvases by business module",
    package: "product",
    fields: {
      canvases: field("array", "[{id: cnv_..., name, screens: [screen ids in order]}], every canvas in order; omit to return to canvases by business module"),
    },
    inverse: "put-canvases",
    example: { canvases: [{ id: "cnv_settings", name: "Settings", screens: ["scr_settings"] }], type: "put-canvases" },
  },
  "set-default-screen": {
    purpose: "Choose the Screen that reads and renders use by default",
    package: "product",
    fields: {
      screenId: field("string", "Screen id; omit to clear the default", {
        prefix: "scr_",
      }),
    },
    inverse: "set-default-screen",
    example: { screenId: "scr_settings", type: "set-default-screen" },
  },
  "set-foundation-dependency": {
    purpose: "Point a Product at its Foundation Package",
    package: "product",
    fields: {
      dependency: required(
        "object",
        "{packageId:pkg_..., path: relative Package path, activeThemeIds?: the Foundation theme ids this Product uses}",
      ),
    },
    inverse: "set-foundation-dependency",
    example: {
      dependency: {
        activeThemeIds: ["theme_theme_light"],
        packageId: "pkg_acme_foundation",
        path: "acme-foundation.smallpen",
      },
      type: "set-foundation-dependency",
    },
  },
  "set-active-token-themes": {
    purpose:
      "Store the active token themes (the whole selection, one theme per group); a Product may name its Foundation's themes",
    package: "any",
    fields: {
      themePaths: required(
        "array",
        "Unique \"<group>/<name>\" theme paths; reads take --theme GROUP/NAME without writing",
      ),
    },
    inverse: "restore-canonical-entry and/or set-foundation-dependency",
    example: {
      themePaths: ["Theme/Dark"],
      type: "set-active-token-themes",
    },
  },
  "set-instance-override": {
    purpose:
      "Override one field of one node inside an Instance without changing the shared component",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: BASE_PRESENTATION_ID,
      nodeId: required("string", "The INSTANCE node id", { prefix: "node_" }),
      overridePath: required(
        "string",
        "<sourceNodeId>:<field>, or <nestedInstanceId>__<sourceNodeId>:<field>",
      ),
      value: required("any", "New value for the field"),
    },
    inverse: "clear-instance-override or set-instance-override",
    example: {
      nodeId: "node_add_button",
      overridePath: "node_button_label:text",
      screenId: "scr_home",
      type: "set-instance-override",
      value: "Add task",
    },
  },
  "set-token-value": {
    purpose: "Change the base value of one Token (tokenId preferred, or path)",
    package: "foundation",
    fields: {
      tokenId: field("string", "Token id (tok_...)", { prefix: "tok_" }),
      path: field("string", "Token path, when tokenId is not given"),
      value: required("any", "New value; must match the Token type (smallpen schema token-types)"),
      filePath: field("string", "Accepted for compatibility and ignored"),
    },
    oneOf: [["tokenId", "path"]],
    inverse: "restore-canonical-entry",
    example: { tokenId: "tok_color_brand", type: "set-token-value", value: "#7f67be" },
  },
  "update-component-node": {
    purpose: "Change fields of one node inside one Component variant",
    package: "foundation",
    fields: {
      componentId: COMPONENT_ID,
      variantId: required("string", "Variant id (var_...)", { prefix: "var_" }),
      nodeId: NODE_ID,
      changes: {
        ...NODE_CHANGES,
        description: `${NODE_CHANGES.description}. To change children, read the complete Component Set and replace it with put-component-set.`,
      },
      unset: field("array", "Field names to remove"),
    },
    inverse: "restore-canonical-entry",
    example: {
      changes: { textStyle: { fontSize: 14, fontWeight: 600, textAlign: "center" } },
      componentId: "cmp_button",
      nodeId: "node_button_label",
      type: "update-component-node",
      variantId: "var_button_secondary",
    },
  },
  "update-presentation": {
    purpose:
      "Change Presentation fields: name, viewport, background, pixel grid, or prototypeFlows",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: PRESENTATION_ID,
      changes: required("object", "Presentation fields to set; see: smallpen schema presentation"),
    },
    inverse: "update-presentation",
    example: {
      changes: { name: "Mobile", viewport: { height: 640, width: 360 } },
      presentationId: "pres_home_mobile",
      screenId: "scr_home",
      type: "update-presentation",
    },
  },
  "update-presentation-node": {
    purpose: "Change fields of one node (resize the root to resize the rendered screen)",
    package: "product",
    fields: {
      screenId: SCREEN_ID,
      presentationId: PRESENTATION_ID,
      nodeId: NODE_ID,
      changes: NODE_CHANGES,
    },
    inverse: "update-presentation-node",
    example: {
      changes: { height: 640, width: 360 },
      nodeId: "node_home_root",
      presentationId: "pres_home_mobile",
      screenId: "scr_home",
      type: "update-presentation-node",
    },
  },
  "update-component": {
    purpose: "Rename a located Component or change its path",
    package: "product",
    fields: {
      componentId: required("string", "Located Component id (cmp_...)", {
        prefix: "cmp_",
      }),
      changes: required("object", "{name?, path?}"),
    },
    inverse: "update-component",
    example: {
      changes: { path: "Panels" },
      componentId: "cmp_settings_panel",
      type: "update-component",
    },
  },
});
