import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm, type Resolver } from 'react-hook-form';
import type { z } from 'zod';
import { formatINR } from '@gcs/shared';
import { menuCategorySchema, menuItemSchema } from '@gcs/validation';
import { Badge, Checkbox, Field, Input, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { ImageUpload } from '../components/image-upload.js';
import { fieldError, ResourcePage, SaveBar } from '../components/kit.js';
import type { MenuCategoryRow, MenuItemRow } from '../types.js';

const useCategories = () => useQuery({ queryKey: ['/menu/categories', 'all'], queryFn: () => api.get<MenuCategoryRow[]>('/api/v1/admin/menu/categories?pageSize=100') });

/** "Cool Drinks" → "cool-drinks" (the category's web address name, made for the staff). */
function slugify(name: string): string {
  const s = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return s.length >= 3 ? s : `${s || 'menu'}-items`.replace(/^-/, '');
}

type CatV = z.input<typeof menuCategorySchema>;
/** Validates with the web address name filled in from the category name. */
const categoryResolver: Resolver<CatV> = (values, ctx, opts) => zodResolver(menuCategorySchema)({ ...values, slug: values.slug || slugify(values.name ?? '') }, ctx, opts);

function CategoryForm({ initial, save, saving, error }: { initial: MenuCategoryRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const { register, handleSubmit, formState } = useForm<CatV>({ resolver: categoryResolver, defaultValues: initial ?? { name: '', slug: '', sortOrder: 0, isActive: true } });
  return (
    <form onSubmit={handleSubmit((v) => save(v))} className="space-y-4" noValidate>
      <Field label="Category name" error={formState.errors.name?.message ?? formState.errors.slug?.message}>{(ids) => <Input {...ids} placeholder="e.g. Snacks" {...register('name')} />}</Field>
      <Checkbox label="Show on the menu" {...register('isActive')} />
      <details className="menu-more">
        <summary>More options</summary>
        <div className="mt-3">
          <Field label="Position in the list" hint="Smaller numbers show first" error={formState.errors.sortOrder?.message}>{(ids) => <Input {...ids} type="number" className="max-w-[8rem]" {...register('sortOrder', { valueAsNumber: true })} />}</Field>
        </div>
      </details>
      <SaveBar saving={saving} error={error} invalid={Object.keys(formState.errors).length > 0} />
    </form>
  );
}

function ItemForm({ initial, save, saving, error }: { initial: MenuItemRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const cats = useCategories();
  type V = z.input<typeof menuItemSchema>;
  const { register, handleSubmit, formState, control, watch } = useForm<V>({
    resolver: zodResolver(menuItemSchema),
    defaultValues: initial ? { ...initial, taxRatePercent: Number(initial.taxRatePercent) } : { categoryId: '', name: '', price: '', taxRatePercent: 5, isVeg: true, isAvailable: true, trackInventory: false, lowStockThreshold: 5, sortOrder: 0, isActive: true },
  });
  const e = formState.errors;
  return (
    <form onSubmit={handleSubmit((v) => save(v))} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Item name" error={e.name?.message}>{(ids) => <Input {...ids} placeholder="e.g. Veg puff" {...register('name')} />}</Field>
        <Field label="Category" error={e.categoryId?.message}>{(ids) => <Select {...ids} {...register('categoryId')}><option value="">Choose…</option>{cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}</Field>
        <Field label="Price (₹)" error={e.price?.message}>{(ids) => <Input {...ids} inputMode="decimal" placeholder="e.g. 40" {...register('price')} />}</Field>
        <Controller
          control={control}
          name="isVeg"
          render={({ field }) => (
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium">Type</legend>
              <div className="flex gap-2" role="radiogroup" aria-label="Type">
                {([[true, 'Veg'], [false, 'Non-veg']] as const).map(([v, l]) => (
                  <button key={l} type="button" role="radio" aria-checked={field.value === v} onClick={() => field.onChange(v)} className={`menu-type${field.value === v ? ' is-on' : ''}`}>
                    <span className={`menu-dot ${v ? 'is-veg' : 'is-nonveg'}`} aria-hidden />{l}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
        />
      </div>
      <Controller control={control} name="imageUrl" render={({ field }) => <ImageUpload purpose="menu" value={field.value} onChange={field.onChange} />} />
      <Checkbox label="Available now" {...register('isAvailable')} />

      <details className="menu-more">
        <summary>More options</summary>
        <div className="mt-3 space-y-4">
          <Field label="Description" error={fieldError(e, 'description')}>{(ids) => <Textarea {...ids} rows={2} {...register('description')} />}</Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="GST %" error={e.taxRatePercent?.message}>{(ids) => <Select {...ids} {...register('taxRatePercent', { valueAsNumber: true })}>{[0, 5, 12, 18, 28].map((t) => <option key={t} value={t}>{t}%</option>)}</Select>}</Field>
            <Field label="Cost price (₹)" hint="Only for profit reports" error={fieldError(e, 'costPrice')}>{(ids) => <Input {...ids} inputMode="decimal" {...register('costPrice', { setValueAs: (v: string) => (v === '' ? null : v) })} />}</Field>
          </div>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            <Checkbox label="Track stock" {...register('trackInventory')} />
            {watch('trackInventory') && <Field label="Alert when stock is below" error={e.lowStockThreshold?.message}>{(ids) => <Input {...ids} type="number" className="max-w-[8rem]" {...register('lowStockThreshold', { valueAsNumber: true })} />}</Field>}
          </div>
          <Checkbox label="Show on the menu" {...register('isActive')} />
        </div>
      </details>
      <SaveBar saving={saving} error={error} invalid={Object.keys(formState.errors).length > 0} />
    </form>
  );
}

export function MenuPage() {
  const { can } = useAuth();
  const manage = can('menu:manage');
  const cats = useCategories();
  const [categoryId, setCategoryId] = useState('');
  return (
    <div className="space-y-10">
      <ResourcePage<MenuItemRow>
        title="Food & drinks"
        description="What customers can order to their station. Turn off “Available now” when an item runs out."
        endpoint="/menu/items"
        params={{ categoryId }}
        canManage={manage}
        newLabel="Add item"
        rowActions={{ name: (i) => i.name, noun: 'item' }}
        filters={<Select aria-label="Category" className="max-w-xs" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">All categories</option>{cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}
        columns={[
          { header: 'Item', cell: (i) => <div className="flex items-center gap-3">{i.imageUrl ? <img src={i.imageUrl} alt="" className="h-10 w-10 rounded-lg object-cover" /> : <div className="h-10 w-10 rounded-lg bg-elevated" />}<div><p className="font-medium"><span aria-label={i.isVeg ? 'Veg' : 'Non-veg'} className={`menu-dot mr-1.5 ${i.isVeg ? 'is-veg' : 'is-nonveg'}`} />{i.name}</p><p className="text-xs text-muted">{i.category.name}</p></div></div> },
          { header: 'Price', className: 'adm-col-price', cell: (i) => formatINR(i.price) },
          { header: 'Status', className: 'adm-col-status', cell: (i) => (!i.isActive ? <Badge>Hidden</Badge> : !i.isAvailable ? <Badge tone="warning">Not available</Badge> : i.trackInventory && i.stockQuantity <= i.lowStockThreshold ? <Badge tone="warning">Low stock · {i.stockQuantity}</Badge> : <Badge tone="success">Available</Badge>) },
        ]}
        renderForm={(p) => <ItemForm {...p} />}
      />
      <ResourcePage<MenuCategoryRow>
        title="Categories"
        description="Groups on the menu, like Snacks or Drinks."
        endpoint="/menu/categories"
        canManage={manage}
        newLabel="Add category"
        rowActions={{ name: (c) => c.name, noun: 'category' }}
        columns={[
          { header: 'Category', cell: (c) => c.name },
          { header: 'Status', className: 'adm-col-status', cell: (c) => (c.isActive ? <Badge tone="success">On the menu</Badge> : <Badge>Hidden</Badge>) },
        ]}
        renderForm={(p) => <CategoryForm {...p} />}
      />
    </div>
  );
}
