import { render } from "@testing-library/react-native";
import { Dimensions, StyleSheet, Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Sheet } from "../components/ui.tsx";

const metrics = {
  frame: { x: 0, y: 0, width: 393, height: 852 },
  insets: { top: 59, left: 0, right: 0, bottom: 34 },
};

function renderSheet() {
  return render(
    <SafeAreaProvider initialMetrics={metrics}>
      <Sheet visible title="Artikull i ri" onClose={() => {}} testID="s">
        <Text>Ruaj</Text>
      </Sheet>
    </SafeAreaProvider>,
  );
}

describe("Sheet layout", () => {
  it("keeps its content above the home indicator and lets it scroll", async () => {
    const view = await renderSheet();
    const scroll = view.getByTestId("s-scroll");
    expect(StyleSheet.flatten(scroll.props.style)).toMatchObject({ flexShrink: 1, flexGrow: 0 });
    expect(StyleSheet.flatten(scroll.props.contentContainerStyle).paddingBottom).toBe(24 + 34);
  });

  it("limits the sheet's height to the screen below the status bar", async () => {
    const view = await renderSheet();
    const panel = view.getByTestId("s-panel");
    expect(StyleSheet.flatten(panel.props.style).maxHeight).toBe(Dimensions.get("window").height - 59 - 24);
  });

  it("keeps the header below the status bar when the keyboard opens: the sheet and its scroll area shrink", async () => {
    const view = await renderSheet();
    // The room above the sheet equals the status bar plus a margin, so the keyboard's padding cannot push it higher.
    expect(StyleSheet.flatten(view.getByTestId("s").props.style)).toMatchObject({ paddingTop: 59 + 24 });
    const avoiding = view.getByTestId("s-avoiding");
    expect(StyleSheet.flatten(avoiding.props.style)).toMatchObject({ flexShrink: 1 });
    expect(StyleSheet.flatten(view.getByTestId("s-panel").props.style)).toMatchObject({ flexShrink: 1 });
  });

  it("does not pass the Android translucent-bar props, which edge-to-edge makes no-ops", async () => {
    const view = await renderSheet();
    const modal = view.toJSON();
    const host = (Array.isArray(modal) ? modal[0] : modal)?.children?.[0];
    expect(typeof host === "object" && host.type).toBe("Modal");
    const props = (typeof host === "object" ? host.props : {}) as Record<string, unknown>;
    expect(props.statusBarTranslucent).toBeUndefined();
    expect(props.navigationBarTranslucent).toBeUndefined();
  });
});
