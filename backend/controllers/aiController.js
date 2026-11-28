import Task from '../models/Task.js';
import mongoose from 'mongoose';

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

async function generateGemini(prompt, json = false) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const error = new Error('AI features are not configured. Add GEMINI_API_KEY to the backend environment.');
    error.status = 503;
    throw error;
  }

  let response;
  try {
    response = await fetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
          ...(json ? { responseMimeType: 'application/json' } : {})
        }
      }),
      signal: AbortSignal.timeout(30000)
    });
  } catch (cause) {
    console.error('Gemini request could not reach the provider:', cause.message);
    const error = new Error(cause.name === 'TimeoutError'
      ? 'The AI service took too long to respond. Please try again.'
      : 'Could not reach the AI service. Check the backend network connection and try again.');
    error.status = 503;
    throw error;
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error('Gemini request failed:', response.status, result.error?.message || 'Unknown provider error');
    const error = new Error(response.status === 429
      ? 'AI is busy right now. Please try again shortly.'
      : 'The AI service could not complete this request. Please try again.');
    error.status = response.status === 429 ? 503 : 502;
    throw error;
  }
  const text = result.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('').trim();
  if (!text) {
    const error = new Error('The AI service returned an empty response. Please try again.');
    error.status = 502;
    throw error;
  }
  return text;
}

export async function breakDownTask(req, res) {
  const { taskId } = req.body || {};
  if (typeof taskId !== 'string' || !mongoose.isValidObjectId(taskId)) {
    return res.status(400).json({ success: false, message: 'Provide a valid task ID.' });
  }
  const task = await Task.findOne({ _id: taskId, userId: req.user.id });
  if (!task) return res.status(404).json({ success: false, message: 'Task not found' });

  const text = await generateGemini(
    `Break this task into 3 to 7 small, concrete, sequential steps. Keep each step concise and actionable. Do not include the parent task as a step. Return only JSON in this shape: {"steps":["..."]}.\nTask: ${task.title}\nDetails: ${task.description?.trim() || 'None'}\nDue date: ${task.dueDate || 'Not set'}\nPriority: ${task.priority}\nCategory: ${task.category}`,
    true
  );
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    const error = new Error('The AI service returned an unreadable plan. Please try again.');
    error.status = 502;
    throw error;
  }
  const steps = Array.isArray(parsed.steps)
    ? parsed.steps.filter(step => typeof step === 'string').map(step => step.trim()).filter(Boolean).slice(0, 7)
    : [];
  if (steps.length < 3) {
    const error = new Error('The AI service could not create enough actionable steps. Please try again.');
    error.status = 502;
    throw error;
  }
  task.steps = steps.map(step => ({ text: step, completed: false }));
  await task.save();
  return res.status(200).json({ success: true, message: 'Task checklist created successfully', data: { steps: task.steps } });
}

export async function getWeeklySummary(req, res) {
  const now = new Date();
  const start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const tasks = await Task.find({ userId: req.user.id }).sort({ updatedAt: -1 }).limit(200).lean();
  const summaryTasks = tasks.map(task => ({
    title: task.title,
    status: task.status || (task.completed ? 'Completed' : 'Pending'),
    priority: task.priority || 'medium',
    category: task.category || 'Personal',
    dueDate: task.dueDate || null,
    createdThisWeek: new Date(task.createdAt) >= start,
    updatedThisWeek: new Date(task.updatedAt || task.createdAt) >= start,
    completedThisWeek: (task.status === 'Completed' || task.completed) && new Date(task.updatedAt || task.createdAt) >= start
  }));
  const active = summaryTasks.filter(task => task.status !== 'Completed');
  const completedThisWeek = summaryTasks.filter(task => task.completedThisWeek).length;
  const overdue = summaryTasks.filter(task => task.status !== 'Completed' && task.dueDate && task.dueDate < now.toISOString().slice(0, 10)).length;
  const prompt = `Write a concise, encouraging weekly productivity review (120-180 words) for the user. Use the provided task data only. Mention completed this week, active workload, overdue items if any, and give 2 practical priorities for the next few days. Avoid inventing events, judging the user, or claiming a task was completed this week unless completedThisWeek is true.\nPeriod: ${start.toISOString().slice(0, 10)} through ${now.toISOString().slice(0, 10)}\nCompleted this week: ${completedThisWeek}\nCurrently active tasks: ${active.length}\nOverdue active tasks: ${overdue}\nTask data: ${JSON.stringify(summaryTasks)}`;
  const summary = await generateGemini(prompt);
  return res.status(200).json({
    success: true,
    message: 'Weekly summary generated successfully',
    data: { summary, period: { start: start.toISOString(), end: now.toISOString() }, completedThisWeek, activeTasks: active.length, overdueTasks: overdue }
  });
}
