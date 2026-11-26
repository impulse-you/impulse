import { addMainTools } from '../agent/turn.ts'
import { addTaskTools } from '../agent/task.ts'
import { agentMailTools } from './agent-mail.ts'
import { imageTools } from '../media/images.ts'
import { placeTools } from '../place/places.ts'
import { videoTools } from '../media/video.ts'
import { fileTools } from '../media/files.ts'

addMainTools((user) => [...agentMailTools(user), ...imageTools(user), ...placeTools(user), ...fileTools(user.id)])
addTaskTools((user) => [...agentMailTools(user), ...imageTools(user), ...videoTools(user.id), ...fileTools(user.id)])
