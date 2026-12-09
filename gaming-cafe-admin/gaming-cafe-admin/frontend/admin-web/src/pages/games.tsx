import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { CONSOLE_TYPES } from '@gcs/types';
import { GAME_GENRES, gameSchema } from '@gcs/validation';
import { Badge, Checkbox, Field, Input, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { ImageUpload, VideoUpload } from '../components/image-upload.js';
import { ResourcePage, SaveBar } from '../components/kit.js';
import { CONSOLE_LABEL, type GameRow, type StationRow } from '../types.js';

type V = z.input<typeof gameSchema>;
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 60);

function GameForm({ initial, save, saving, error }: { initial: GameRow | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown }) {
  const stations = useQuery({ queryKey: ['stations-all'], queryFn: () => api.get<StationRow[]>('/api/v1/admin/stations?pageSize=100') });
  const { register, handleSubmit, formState, control, setValue, getValues } = useForm<V>({
    resolver: zodResolver(gameSchema),
    defaultValues: initial
      ? { ...initial, genre: initial.genre as V['genre'], supportedConsoles: initial.supportedConsoles as V['supportedConsoles'], stationIds: initial.stationGames.map((s) => s.stationId) }
      : { title: '', slug: '', genre: 'ACTION', supportedConsoles: ['PS5'], minPlayers: 1, maxPlayers: 2, isMultiplayer: false, isFeatured: false, isActive: true, sortOrder: 0, stationIds: [] },
  });
  const e = formState.errors;
  return (
    <form onSubmit={handleSubmit((v) => save(v))} className="space-y-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" error={e.title?.message}>{(ids) => <Input {...ids} {...register('title', { onBlur: (ev: { target: { value: string } }) => !getValues('slug') && setValue('slug', slugify(ev.target.value)) })} />}</Field>
        <Field label="URL name" error={e.slug?.message}>{(ids) => <Input {...ids} {...register('slug')} />}</Field>
        <Field label="Genre" error={e.genre?.message}>{(ids) => <Select {...ids} {...register('genre')}>{GAME_GENRES.map((g) => <option key={g} value={g}>{g.toLowerCase()}</option>)}</Select>}</Field>
        <Field label="Age rating" error={e.ageRating?.message}>{(ids) => <Input {...ids} placeholder="PEGI 12" {...register('ageRating')} />}</Field>
        <Field label="Min players" error={e.minPlayers?.message}>{(ids) => <Input {...ids} type="number" {...register('minPlayers', { valueAsNumber: true })} />}</Field>
        <Field label="Max players" error={e.maxPlayers?.message}>{(ids) => <Input {...ids} type="number" {...register('maxPlayers', { valueAsNumber: true })} />}</Field>
      </div>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Consoles</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{CONSOLE_TYPES.map((c) => <Checkbox key={c} label={CONSOLE_LABEL[c]} value={c} {...register('supportedConsoles')} />)}</div>
        {e.supportedConsoles && <p className="mt-1 text-xs text-danger">{e.supportedConsoles.message ?? 'Choose at least one'}</p>}
      </fieldset>
      <Field label="Description" error={e.description?.message}>{(ids) => <Textarea {...ids} {...register('description')} />}</Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Controller control={control} name="coverImageUrl" render={({ field }) => <ImageUpload purpose="game" label="Cover image" value={field.value} onChange={field.onChange} />} />
        <Controller control={control} name="videoUrl" render={({ field }) => <VideoUpload purpose="game" label="Game clip" value={field.value} onChange={field.onChange} />} />
      </div>
      {e.videoUrl && <p role="alert" className="text-xs text-danger">{e.videoUrl.message}</p>}
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Installed on stations</legend>
        <div className="grid max-h-40 grid-cols-2 gap-2 overflow-y-auto">{stations.data?.map((s) => <Checkbox key={s.id} label={`${s.name} (${s.code})`} value={s.id} {...register('stationIds')} />)}</div>
      </fieldset>
      <div className="flex flex-wrap gap-6">
        <Checkbox label="Multiplayer" {...register('isMultiplayer')} />
        <Checkbox label="Featured on website" {...register('isFeatured')} />
        <Checkbox label="Visible" {...register('isActive')} />
      </div>
      <SaveBar saving={saving} error={error} invalid={Object.keys(formState.errors).length > 0} />
    </form>
  );
}

export function GamesPage() {
  const { can } = useAuth();
  return (
    <ResourcePage<GameRow>
      title="Game library"
      endpoint="/games"
      canManage={can('game:manage')}
      newLabel="Add game"
      columns={[
        { header: 'Game', cell: (g) => <div className="flex items-center gap-3">{g.coverImageUrl ? <img src={g.coverImageUrl} alt="" className="h-12 w-9 rounded object-cover" /> : <div className="h-12 w-9 rounded bg-elevated" />}<div><p className="font-medium">{g.title}</p><p className="text-xs text-muted">{g.genre.toLowerCase()}</p></div></div> },
        { header: 'Consoles', cell: (g) => g.supportedConsoles.map((c) => CONSOLE_LABEL[c]).join(', ') },
        { header: 'Players', cell: (g) => (g.minPlayers === g.maxPlayers ? g.minPlayers : `${g.minPlayers}–${g.maxPlayers}`) },
        { header: 'Stations', cell: (g) => g.stationGames.length },
        { header: '', cell: (g) => <div className="flex gap-1">{g.videoUrl && <Badge tone="brand">▶ video</Badge>}{g.isFeatured && <Badge tone="brand">featured</Badge>}{!g.isActive && <Badge>hidden</Badge>}</div> },
      ]}
      renderForm={(p) => <GameForm {...p} />}
    />
  );
}
