// Agent tools that live in their own modules, given to the main agent and to tasks.
import { addMainTools } from './turn.ts'
import { addTaskTools } from './task.ts'
import { bookingTool } from './booked.ts'

// A booking is confirmed by a task on a site, or by the agent after a call to a business.
addMainTools((user) => [bookingTool(user)])
addTaskTools((user) => [bookingTool(user)])
