// The ledger's tool, for the main agent and for tasks: what the person bought before ("my usual").
import { addMainTools } from '../agent/turn.ts'
import { addTaskTools } from '../agent/task.ts'
import { pastOrdersTool } from './ledger.ts'

addMainTools((user) => [pastOrdersTool(user)])
addTaskTools((user) => [pastOrdersTool(user)])
