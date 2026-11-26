import { addMainTools } from '../agent/turn.ts'
import { addTaskTools } from '../agent/task.ts'
import { agentMailTools } from './agent-mail.ts'
import { imageTools } from '../media/images.ts'

addMainTools((user) => [...agentMailTools(user), ...imageTools(user)])
addTaskTools((user) => [...agentMailTools(user), ...imageTools(user)])
