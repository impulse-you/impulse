// The one model the app asks, made once. Which one it is follows pick.ts; tests hand in the scripted stand-in.
import { Platform } from 'react-native'
import { isRunningInExpoGo } from 'expo'
import * as Device from 'expo-device'
import { Paths } from 'expo-file-system'
import { chosenModel, modelPath, ready } from './download'
import { engineFor, modelFor, type Engine, type ModelFile } from './pick'
import { computerModel } from './computer'
import { phoneModel } from './llama'
import { inLanes } from './lanes'
import type { LocalModel } from './types'

let current: LocalModel | undefined

/** For tests and the design catalog: the model every call then asks. */
export function setModel(m: LocalModel | undefined) {
  current = m
}

/** Lets go of the model in memory (erasing everything deletes its file next). */
export async function releaseModel(): Promise<void> {
  const m = current
  current = undefined
  await m?.release?.().catch(() => undefined)
}

/** Where the model runs on this build. */
export function engine(): Engine {
  return engineFor({ os: Platform.OS, expoGo: isRunningInExpoGo(), dev: __DEV__, devUrl: process.env.EXPO_PUBLIC_DEV_MODEL_URL })
}

/** The model file this phone should have, or why it can have none. */
export async function phoneChoice(): Promise<{ model: ModelFile } | { why: 'memory' | 'space' }> {
  return modelFor({ memory: Device.totalMemory, freeDisk: Paths.availableDiskSpace, kept: await chosenModel() })
}

/** The model, ready to ask, or undefined while there is none yet (the file is still to come). */
export async function theModel(): Promise<LocalModel | undefined> {
  if (current) return current
  const where = engine()
  if (where === 'computer') return (current = inLanes(computerModel(process.env.EXPO_PUBLIC_DEV_MODEL_URL!)))
  if (where === 'none') return undefined
  const choice = await phoneChoice()
  if (!('model' in choice) || !(await ready(choice.model))) return undefined
  return (current = inLanes(phoneModel(modelPath(choice.model).uri, choice.model.name, { gpu: Platform.OS === 'ios' })))
}
