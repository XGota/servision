import { useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { VAT_LETTERS, type MenuCategory, type MenuItem, type VatLetter } from "@servision/api-client";
import { client } from "../api.ts";
import { useSession } from "../auth/AuthProvider.tsx";
import { ConnectionBanner } from "../components/ConnectionBanner.tsx";
import { LoadingView, StatusView } from "../components/StatusViews.tsx";
import { Banner, Button, Card, Chip, Field, Sheet, confirmAction } from "../components/ui.tsx";
import { errorMessage } from "../errors.ts";
import { o } from "../i18n/owner.ts";
import { formatEuro, parseEuroToE4, priceInputText } from "../money.ts";
import { space, type, usePalette, type Palette } from "../theme.ts";
import { useRemote } from "../useRemote.ts";

const NAME_MAX = 80;

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.md, paddingBottom: space.xl },
    head: { flexDirection: "row", alignItems: "center", gap: space.sm },
    headMain: { flex: 1 },
    title: { fontSize: 20, fontWeight: "700", color: p.ink },
    meta: { ...type.meta, color: p.muted },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
    item: { borderTopWidth: 1, borderTopColor: p.line, paddingTop: space.md, gap: space.sm },
    itemHead: { flexDirection: "row", alignItems: "center", gap: space.sm },
    itemName: { fontSize: 17, fontWeight: "700", color: p.ink },
    itemPrice: { ...type.body, fontWeight: "700", color: p.ink },
    off: { opacity: 0.55 },
    switchRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
    label: { ...type.meta, fontWeight: "700", color: p.muted },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

type Editor =
  | { kind: "category"; category: MenuCategory | null }
  | { kind: "item"; categoryId: string; item: MenuItem | null };

/** The name checks shared by both forms; the message, or null when fine. */
function nameProblem(nameSq: string, nameEn: string): string | null {
  if (nameSq.trim().length === 0) return o.menu.nameRequired;
  if (nameSq.trim().length > NAME_MAX || nameEn.trim().length > NAME_MAX) return o.menu.nameTooLong;
  return null;
}

function CategoryForm(props: { category: MenuCategory | null; onSaved: () => void }) {
  const { venue } = useSession();
  const { category } = props;
  const [nameSq, setNameSq] = useState(category?.nameSq ?? "");
  const [nameEn, setNameEn] = useState(category?.nameEn ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const invalid = nameProblem(nameSq, nameEn);
    setProblem(invalid);
    setFailure(null);
    if (invalid) return;
    setSaving(true);
    try {
      const input = { nameSq: nameSq.trim(), nameEn: nameEn.trim() === "" ? null : nameEn.trim() };
      if (category) await client.updateCategory(venue.id, category.id, input);
      else await client.createCategory(venue.id, nameEn.trim() === "" ? { nameSq: input.nameSq } : input);
      props.onSaved();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Field label={o.menu.nameSq} value={nameSq} onChangeText={setNameSq} error={problem} testID="category-name-sq" />
      <Field label={o.menu.nameEn} value={nameEn} onChangeText={setNameEn} testID="category-name-en" />
      {failure ? <Banner kind="error" text={failure} testID="form-error" /> : null}
      <Button label={saving ? o.common.saving : o.common.save} busy={saving} onPress={() => void save()} testID="category-save" />
    </>
  );
}

function ItemForm(props: { categoryId: string; item: MenuItem | null; onSaved: () => void }) {
  const { venue } = useSession();
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { item } = props;
  const [nameSq, setNameSq] = useState(item?.nameSq ?? "");
  const [nameEn, setNameEn] = useState(item?.nameEn ?? "");
  const [price, setPrice] = useState(item ? priceInputText(item.priceE4) : "");
  const [vat, setVat] = useState<VatLetter | null>(item?.vatLetter ?? null);
  const [available, setAvailable] = useState(item?.available ?? true);
  const [problems, setProblems] = useState<{ name?: string; price?: string; vat?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const priceE4 = parseEuroToE4(price);
    const found = {
      name: nameProblem(nameSq, nameEn) ?? undefined,
      price: priceE4 === null ? o.menu.priceInvalid : undefined,
      vat: vat === null ? o.menu.vatRequired : undefined,
    };
    setProblems(found);
    setFailure(null);
    if (found.name || found.price || found.vat || priceE4 === null || vat === null) return;
    setSaving(true);
    try {
      const en = nameEn.trim();
      if (item) {
        await client.updateItem(venue.id, item.id, {
          nameSq: nameSq.trim(),
          nameEn: en === "" ? null : en,
          priceE4,
          vatLetter: vat,
          available,
        });
      } else {
        await client.createItem(venue.id, {
          categoryId: props.categoryId,
          nameSq: nameSq.trim(),
          ...(en === "" ? {} : { nameEn: en }),
          priceE4,
          vatLetter: vat,
          available,
        });
      }
      props.onSaved();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Field label={o.menu.nameSq} value={nameSq} onChangeText={setNameSq} error={problems.name} testID="item-name-sq" />
      <Field label={o.menu.nameEn} value={nameEn} onChangeText={setNameEn} testID="item-name-en" />
      <Field
        label={o.menu.price}
        value={price}
        onChangeText={setPrice}
        placeholder={o.menu.pricePlaceholder}
        keyboardType="decimal-pad"
        error={problems.price}
        testID="item-price"
      />
      <View>
        <Text style={s.label}>{o.menu.vat}</Text>
        <View style={s.chips}>
          {VAT_LETTERS.map((letter) => (
            <Chip
              key={letter}
              label={`${letter} · ${o.menu.vatNames[letter]}`}
              selected={vat === letter}
              onPress={() => setVat(letter)}
              testID={`vat-${letter}`}
            />
          ))}
        </View>
        {problems.vat ? <Banner kind="error" text={problems.vat} testID="vat-error" /> : null}
      </View>
      <View style={s.switchRow}>
        <Switch value={available} onValueChange={setAvailable} testID="item-available" accessibilityLabel={o.menu.available} />
        <Text style={s.itemPrice}>{o.menu.available}</Text>
      </View>
      {failure ? <Banner kind="error" text={failure} testID="form-error" /> : null}
      <Button label={saving ? o.common.saving : o.common.save} busy={saving} onPress={() => void save()} testID="item-save" />
    </>
  );
}

/**
 * The menu editor: categories with their items. Add and edit open a sheet; prices are typed in euros with a comma
 * ("1,50") and sent as exact e4; the VAT letter is chosen by its plain name; reordering swaps neighbours with the
 * up and down buttons; deleting asks first (it hides, order lines keep their name and price).
 */
export default function MenuScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { venue } = useSession();
  const menu = useRemote(() => client.getMenu(venue.id));
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** Availability shown while its request is out. */
  const [shown, setShown] = useState<Record<string, boolean>>({});

  /** Runs one change, then reloads; an error shows as a banner. */
  const perform = async (change: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(null);
    try {
      await change();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      await menu.reload();
      setShown({});
      setBusy(false);
    }
  };

  /** Gives the list its new order: every entry whose `sortOrder` differs from its place (1, 2, 3, ...) is updated. */
  const reorder = <T extends { id: string; sortOrder: number }>(
    list: readonly T[],
    index: number,
    delta: -1 | 1,
    update: (id: string, sortOrder: number) => Promise<unknown>,
  ) => {
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    const next = [...list];
    [next[index], next[target]] = [next[target]!, next[index]!];
    void perform(() =>
      Promise.all(
        next.flatMap((entry, i) => (entry.sortOrder === i + 1 ? [] : [update(entry.id, i + 1)])),
      ),
    );
  };

  if (menu.status === "loading") return <LoadingView testID="menu-loading" label={o.common.loading} />;
  if (menu.status === "error" || !menu.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="menu-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void menu.retry()}
        />
      </View>
    );
  }

  const categories = menu.data.categories;
  const saved = () => {
    setEditor(null);
    void menu.reload();
  };
  const sheetTitle =
    editor?.kind === "category"
      ? editor.category
        ? o.menu.editCategory
        : o.menu.newCategory
      : editor?.item
        ? o.menu.editItem
        : o.menu.newItem;

  return (
    <View style={s.screen}>
      <ConnectionBanner />
      <ScrollView
        contentContainerStyle={s.content}
        refreshControl={
          <RefreshControl refreshing={menu.refreshing} onRefresh={() => void menu.refresh()} tintColor={p.brand} />
        }
      >
        {menu.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        {failure ? <Banner kind="error" text={failure} testID="menu-failure" /> : null}
        <Button
          label={o.menu.addCategory}
          kind="secondary"
          onPress={() => setEditor({ kind: "category", category: null })}
          testID="add-category"
        />
        {categories.length === 0 ? (
          <StatusView testID="menu-empty" title={o.menu.emptyTitle} hint={o.menu.emptyHint} />
        ) : null}
        {categories.map((category, ci) => (
          <Card key={category.id} testID={`category-${category.id}`}>
            <View style={s.head}>
              <View style={s.headMain}>
                <Text style={s.title} accessibilityRole="header">{category.nameSq}</Text>
                {category.nameEn ? <Text style={s.meta}>{category.nameEn}</Text> : null}
              </View>
            </View>
            <View style={s.actions}>
              <Button
                label="▲"
                accessibilityLabel={o.menu.moveUp(category.nameSq)}
                kind="secondary"
                small
                disabled={busy || ci === 0}
                onPress={() => reorder(categories, ci, -1, (id, sortOrder) => client.updateCategory(venue.id, id, { sortOrder }))}
                testID={`move-up-category-${category.id}`}
              />
              <Button
                label="▼"
                accessibilityLabel={o.menu.moveDown(category.nameSq)}
                kind="secondary"
                small
                disabled={busy || ci === categories.length - 1}
                onPress={() => reorder(categories, ci, 1, (id, sortOrder) => client.updateCategory(venue.id, id, { sortOrder }))}
                testID={`move-down-category-${category.id}`}
              />
              <Button
                label={o.common.edit}
                accessibilityLabel={`${o.menu.editCategory}: ${category.nameSq}`}
                kind="secondary"
                small
                onPress={() => setEditor({ kind: "category", category })}
                testID={`edit-category-${category.id}`}
              />
              <Button
                label={o.common.delete}
                accessibilityLabel={`${o.common.delete}: ${category.nameSq}`}
                kind="danger"
                small
                disabled={busy}
                onPress={() =>
                  confirmAction({
                    title: o.menu.deleteCategoryTitle(category.nameSq),
                    message: o.menu.deleteCategoryBody,
                    confirmLabel: o.common.delete,
                    onConfirm: () => perform(() => client.deleteCategory(venue.id, category.id)),
                  })
                }
                testID={`delete-category-${category.id}`}
              />
            </View>

            {category.items.length === 0 ? <Text style={s.meta}>{o.menu.noItems}</Text> : null}
            {category.items.map((item, ii) => {
              const available = shown[item.id] ?? item.available;
              return (
                <View key={item.id} style={s.item} testID={`item-${item.id}`}>
                  <View style={[s.itemHead, !available && s.off]}>
                    <View style={s.headMain}>
                      <Text style={s.itemName}>{item.nameSq}</Text>
                      {item.nameEn ? <Text style={s.meta}>{item.nameEn}</Text> : null}
                    </View>
                    <Text style={s.itemPrice}>
                      {formatEuro(item.priceE4)} · {item.vatLetter}
                    </Text>
                  </View>
                  <View style={s.switchRow}>
                    <Switch
                      value={available}
                      disabled={busy}
                      accessibilityLabel={o.menu.toggleAvailable(item.nameSq)}
                      testID={`item-available-${item.id}`}
                      onValueChange={(value) => {
                        setShown((now) => ({ ...now, [item.id]: value }));
                        void perform(() => client.updateItem(venue.id, item.id, { available: value }));
                      }}
                    />
                    <Text style={s.meta}>{available ? o.menu.available : o.menu.unavailable}</Text>
                  </View>
                  <View style={s.actions}>
                    <Button
                      label="▲"
                      accessibilityLabel={o.menu.moveUp(item.nameSq)}
                      kind="secondary"
                      small
                      disabled={busy || ii === 0}
                      onPress={() => reorder(category.items, ii, -1, (id, sortOrder) => client.updateItem(venue.id, id, { sortOrder }))}
                      testID={`move-up-item-${item.id}`}
                    />
                    <Button
                      label="▼"
                      accessibilityLabel={o.menu.moveDown(item.nameSq)}
                      kind="secondary"
                      small
                      disabled={busy || ii === category.items.length - 1}
                      onPress={() => reorder(category.items, ii, 1, (id, sortOrder) => client.updateItem(venue.id, id, { sortOrder }))}
                      testID={`move-down-item-${item.id}`}
                    />
                    <Button
                      label={o.common.edit}
                      accessibilityLabel={`${o.menu.editItem}: ${item.nameSq}`}
                      kind="secondary"
                      small
                      onPress={() => setEditor({ kind: "item", categoryId: category.id, item })}
                      testID={`edit-item-${item.id}`}
                    />
                    <Button
                      label={o.common.delete}
                      accessibilityLabel={`${o.common.delete}: ${item.nameSq}`}
                      kind="danger"
                      small
                      disabled={busy}
                      onPress={() =>
                        confirmAction({
                          title: o.menu.deleteItemTitle(item.nameSq),
                          message: o.menu.deleteItemBody,
                          confirmLabel: o.common.delete,
                          onConfirm: () => perform(() => client.deleteItem(venue.id, item.id)),
                        })
                      }
                      testID={`delete-item-${item.id}`}
                    />
                  </View>
                </View>
              );
            })}
            <Button
              label={o.menu.addItem}
              kind="secondary"
              onPress={() => setEditor({ kind: "item", categoryId: category.id, item: null })}
              testID={`add-item-${category.id}`}
            />
          </Card>
        ))}
      </ScrollView>

      <Sheet visible={editor !== null} title={sheetTitle} onClose={() => setEditor(null)} testID="menu-sheet">
        {editor?.kind === "category" ? (
          <CategoryForm key={editor.category?.id ?? "new"} category={editor.category} onSaved={saved} />
        ) : null}
        {editor?.kind === "item" ? (
          <ItemForm key={editor.item?.id ?? "new"} categoryId={editor.categoryId} item={editor.item} onSaved={saved} />
        ) : null}
      </Sheet>
    </View>
  );
}
