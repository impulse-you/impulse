// The reader and its rules live in shared/instinct.ts, so the server and the app hold one copy of them. The server
// reads with node:zlib.
import { kindOfZip as kind, readInstinct as read, type InstinctExport } from '../../shared/instinct.ts'
import { nodeInflate, type ReadAt } from './zip.ts'

export * from '../../shared/instinct.ts'

/** The job that reads an upload, and the one that stores the notes when the batch answers (run.ts). */
export const INSTINCT_IMPORT = 'instinct_import'
export const INSTINCT_DISTILLED = 'instinct_distilled'

export const kindOfZip = (size: number, readAt: ReadAt) => kind(size, readAt, nodeInflate)
export const readInstinct = (size: number, readAt: ReadAt, now = new Date()): Promise<InstinctExport | 'impulse' | 'other'> => read(size, readAt, nodeInflate, now)
