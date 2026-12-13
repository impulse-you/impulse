// One item of the vault, being added or changed. The form is drawn from the shared description of the vault's
// forms (shared/vault-forms.ts), the same fields the web shows. A secret already saved is never sent to the
// phone: its field shows dots, typing replaces it, and leaving it empty keeps it. Kept out of screenshots.
import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import { router, useLocalSearchParams } from 'expo-router'
import { useKeptPrivate } from '@/lib/private'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Eye, EyeOff, Lock, Plus, X } from 'lucide-react-native'
import { ADD_TITLE, FORMS, keptHint, kindOf, openExtras, readyToSave, SECTION_OF, toSave, type Editing, type FormField, type Kind } from '@shared/vault-forms'
import { api, reason } from '@/lib/api'
import { Confirm } from '@/ui/Confirm'
import { Button, ErrorLine, Field, Screen, T } from '@/ui/kit'
import { SheetTop } from '@/ui/rows'
import { F, useTheme } from '@/theme'

export default function VaultItemScreen() {
  useKeptPrivate()
  const { c } = useTheme()
  const qc = useQueryClient()
  const p = useLocalSearchParams<{ id?: string; kind?: string }>()
  // Asked for when it opens and never kept: it is the vault.
  const opened = useQuery({ queryKey: ['vault-item', p.id], enabled: !!p.id, gcTime: 0, staleTime: 0, queryFn: () => api<Editing & { section: string }>(`/vault/${p.id}`) })
  const editing = p.id ? opened.data : undefined
  const kind: Kind | undefined = p.id ? (opened.data ? kindOf(opened.data.section, opened.data.fields) : undefined) : (p.kind && p.kind in FORMS ? (p.kind as Kind) : undefined)
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [shown, setShown] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [removing, setRemoving] = useState(false)
  // An item opened to change starts from its everyday details, with the parts it has already open.
  useEffect(() => {
    if (!opened.data) return
    setTyped({ label: opened.data.label, sites: opened.data.sites.join(', '), ...opened.data.fields })
    setOpen(new Set(openExtras(opened.data)))
  }, [opened.data])

  const done = async () => {
    await qc.invalidateQueries({ queryKey: ['vault'] })
    router.back()
  }
  const save = async () => {
    if (!kind) return
    setBusy(true)
    setError(undefined)
    try {
      const v = toSave(typed)
      if (p.id) await api(`/vault/${p.id}`, v, { method: 'PUT' })
      else await api('/vault', { section: SECTION_OF[kind], ...v })
      await done()
    } catch (e) {
      setError(reason(e))
      setBusy(false)
    }
  }

  const field = (f: FormField) => {
    const secret = !!f.secret
    const visible = shown.has(f.key)
    const has = !!(typed[f.key] ?? '')
    return (
      <View key={f.key} style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T v="small" style={{ fontFamily: F.medium }}>{f.label}</T>
          {secret ? <Lock size={12} color={c.inkFaint} /> : null}
        </View>
        <Field
          value={typed[f.key] ?? ''}
          onChangeText={(v) => setTyped((t) => ({ ...t, [f.key]: v }))}
          placeholder={keptHint(f.key, editing, f.placeholder ?? (f.input === 'date' ? 'YYYY-MM-DD' : undefined))}
          secureTextEntry={secret && !visible}
          keyboardType={f.input === 'numeric' ? 'number-pad' : f.input === 'tel' ? 'phone-pad' : f.input === 'date' ? 'numbers-and-punctuation' : 'default'}
          maxLength={f.max}
          autoCapitalize={f.key === 'label' || f.key === 'name' ? 'words' : 'none'}
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          accessibilityLabel={f.label}
          before={
            // Only what was typed here can be shown: a saved secret is not on the phone.
            secret && has ? (
              <Pressable accessibilityRole="button" accessibilityLabel={visible ? 'Hide what you typed' : 'Show what you typed'} hitSlop={10} onPress={() => setShown((s) => { const n = new Set(s); if (n.has(f.key)) n.delete(f.key); else n.add(f.key); return n })}>
                {visible ? <EyeOff size={18} color={c.inkSoft} /> : <Eye size={18} color={c.inkSoft} />}
              </Pressable>
            ) : undefined
          }
        />
        {f.hint ? <T v="fine" tone="faint">{f.hint}</T> : null}
      </View>
    )
  }

  const form = kind ? FORMS[kind] : undefined
  return (
    <Screen edges={['top']}>
      <SheetTop title={p.id ? (opened.data?.label ?? '') : kind ? ADD_TITLE[kind] : ''} onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40, gap: 16 }}>
          {p.id && opened.isLoading ? <ActivityIndicator color={c.inkFaint} style={{ marginTop: 32 }} /> : null}
          {p.id && opened.isError ? <T tone="soft" style={{ textAlign: 'center', padding: 24 }}>This item could not be opened. Check your connection.</T> : null}
          {form && kind ? (
            <>
              {form.fields.map(field)}
              {(form.extras ?? []).map((e) =>
                open.has(e.id) ? (
                  <View key={e.id} style={{ gap: 12 }}>
                    {e.fields.map(field)}
                    <Pressable accessibilityRole="button" hitSlop={8} onPress={() => (setOpen((s) => { const n = new Set(s); n.delete(e.id); return n }), setTyped((t) => Object.fromEntries(Object.entries(t).filter(([k]) => !e.fields.some((f) => f.key === k)))))} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <X size={14} color={c.inkSoft} />
                      <T v="small" tone="soft">{`Remove ${e.label.toLowerCase()}`}</T>
                    </Pressable>
                  </View>
                ) : (
                  <Pressable key={e.id} accessibilityRole="button" onPress={() => setOpen((s) => new Set(s).add(e.id))} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, opacity: pressed ? 0.6 : 1 })}>
                    <Plus size={16} color={c.ink} />
                    <T>{`Add ${e.label.toLowerCase()}`}</T>
                  </Pressable>
                ),
              )}
              <ErrorLine>{error}</ErrorLine>
              <Button label="Save" busy={busy} disabled={!readyToSave(kind, typed, editing)} icon={<Lock size={16} color={c.paper} />} onPress={() => void save()} />
              {p.id ? <Button label="Delete" kind="quiet" size="md" disabled={busy} onPress={() => setRemoving(true)} /> : null}
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
      <Confirm
        open={removing}
        title={`Delete ${opened.data?.label ?? 'this item'}?`}
        text="Impulse will no longer be able to use it. This cannot be undone."
        action="Delete"
        danger
        onClose={() => setRemoving(false)}
        onConfirm={async () => {
          await api(`/vault/${p.id}`, undefined, { method: 'DELETE' })
          await done()
        }}
      />
    </Screen>
  )
}
