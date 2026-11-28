import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { formatINR } from '@gcs/shared';
import { menuCategorySchema, menuItemSchema } from '@gcs/validation';
import { Badge, Checkbox, Field, Input, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { ImageUpload } from '../components/image-upload.js';
import { ActiveBadge, fieldError, ResourcePage, SaveBar } from '../components/kit.js';
import type { MenuCategoryRow, MenuItemRow } from '../types.js';

const useCategories = () => useQuery({ queryKey: ['/menu/categories', 'all'], queryFn: () => api.get<MenuCategoryRow[]>('/api/v1/admin/menu/categories?pageSize=100') });

function CategoryForm({ initial, save, saving, error }: { initial: MenuCategoryRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const { register, handleSubmit, formState } = useForm<z.input<typeof menuCategorySchema>>({ resolver: zodResolver(menuCategorySchema), defaultValues: initial ?? { name: '', slug: '', sortOrder: 0, isActive: true } });
  return (
    <form onSubmit={handleSubmit((v) => save(v))} className="space-y-4" noValidate>
      <Field label="Name" error={formState.errors.name?.message}>{(ids) => <Input {...ids} placeholder="Snacks" {...register('name')} />}</Field>
      <Field label="URL name" error={formState.errors.slug?.message}>{(ids) => <Input {...ids} placeholder="snacks" {...register('slug')} />}</Field>
      <Field label="Order" error={formState.errors.sortOrder?.message}>{(ids) => <Input {...ids} type="number" {...register('sortOrder', { valueAsNumber: true })} />}</Field>
      <Checkbox label="Visible" {...register('isActive')} />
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
        <Field label="Name" error={e.name?.message}>{(ids) => <Input {...ids} {...register('name')} />}</Field>
        <Field label="Category" error={e.categoryId?.message}>{(ids) => <Select {...ids} {...register('categoryId')}><option value="">Choose…</option>{cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}</Field>
        <Field label="Selling price (₹)" error={e.price?.message}>{(ids) => <Input {...ids} inputMode="decimal" {...register('price')} />}</Field>
        <Field label="Cost price (₹)" hint="For margin reports" error={fieldError(e, 'costPrice')}>{(ids) => <Input {...ids} inputMode="decimal" {...register('costPrice', { setValueAs: (v: string) => (v === '' ? null : v) })} />}</Field>
        <Field label="GST %" error={e.taxRatePercent?.message}>{(ids) => <Select {...ids} {...register('taxRatePercent', { valueAsNumber: true })}>{[0, 5, 12, 18, 28].map((t) => <option key={t} value={t}>{t}%</option>)}</Select>}</Field>
        <Field label="Low-stock alert at" error={e.lowStockThreshold?.message}>{(ids) => <Input {...ids} type="number" disabled={!watch('trackInventory')} {...register('lowStockThreshold', { valueAsNumber: true })} />}</Field>
      </div>
      <Field label="Description" error={fieldError(e, 'description')}>{(ids) => <Textarea {...ids} {...register('description')} />}</Field>
      <Controller control={control} name="imageUrl" render={({ field }) => <ImageUpload purpose="menu" value={field.value} onChange={field.onChange} />} />
      <div className="flex flex-wrap gap-6">
        <Checkbox label="Vegetarian" {...register('isVeg')} />
        <Checkbox label="Available now" {...register('isAvailable')} />
        <Checkbox label="Track stock" {...register('trackInventory')} />
        <Checkbox label="Visible" {...register('isActive')} />
      </div>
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
        endpoint="/menu/items"
        params={{ categoryId }}
        canManage={manage}
        newLabel="Add item"
        filters={<Select aria-label="Category" className="max-w-xs" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">All categories</option>{cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}
        columns={[
          { header: 'Item', cell: (i) => <div className="flex items-center gap-3">{i.imageUrl ? <img src={i.imageUrl} alt="" className="h-10 w-10 rounded object-cover" /> : <div className="h-10 w-10 rounded bg-elevated" />}<div><p className="font-medium"><span aria-label={i.isVeg ? 'Vegetarian' : 'Non-vegetarian'} className={`mr-1.5 inline-block h-2.5 w-2.5 rounded-sm border ${i.isVeg ? 'border-success bg-success/60' : 'border-danger bg-danger/60'}`} />{i.name}</p><p className="text-xs text-muted">{i.category.name}</p></div></div> },
          { header: 'Price', cell: (i) => formatINR(i.price) },
          { header: 'Stock', cell: (i) => (i.trackInventory ? <span className={i.stockQuantity <= i.lowStockThreshold ? 'text-warning' : ''}>{i.stockQuantity}</span> : '—') },
          { header: '', cell: (i) => <div className="flex gap-1">{!i.isAvailable && <Badge tone="warning">unavailable</Badge>}{!i.isActive && <Badge>hidden</Badge>}</div> },
        ]}
        renderForm={(p) => <ItemForm {...p} />}
      />
      <ResourcePage<MenuCategoryRow>
        title="Menu categories"
        endpoint="/menu/categories"
        canManage={manage}
        newLabel="Add category"
        columns={[
          { header: 'Category', cell: (c) => c.name },
          { header: 'Order', cell: (c) => c.sortOrder },
          { header: 'Status', cell: (c) => <ActiveBadge active={c.isActive} /> },
        ]}
        renderForm={(p) => <CategoryForm {...p} />}
      />
    </div>
  );
}
