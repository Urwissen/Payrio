import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ENFORCEMENTS, PROFILE_IDS, TRAINING_AREAS } from "@payrio/core";
import type { Ctx } from "../context.js";
import { requireAnyPermission } from "../auth.js";
import { forbidden } from "../errors.js";
import { requestLang } from "../i18n.js";
import { toCsv } from "../services/reports.js";
import * as training from "../services/training.js";
import { body, param, query, user } from "./util.js";

/**
 * Staff training: the employee's own courses (team app), the management dashboard with the
 * HACCP / IfSG quota, course settings, certificates and the public certificate check.
 */
export function registerTrainingRoutes(app: FastifyInstance, ctx: Ctx) {
  const manage = { preHandler: requireAnyPermission("training.manage", "employees.manage") };
  const isManager = (perms: string[]) => perms.includes("training.manage") || perms.includes("employees.manage");
  const lang = (req: Parameters<typeof requestLang>[1]) => requestLang(ctx, req);
  const text = z.union([z.string().max(4000), z.object({ de: z.string().max(4000).optional(), en: z.string().max(4000).optional(), ka: z.string().max(4000).optional() })]);
  const photo = z.string().max(3_000_000);

  // ---------------------------------------------------------------- employee
  app.get("/api/training/me", async (req) => training.myTraining(ctx, user(req).sub, lang(req)));
  app.get("/api/training/courses/:id/learn", async (req) => training.learnCourse(ctx, user(req).sub, param(req, "id"), lang(req)));
  app.post("/api/training/courses/:id/lessons/:lessonId/done", async (req) => training.completeLesson(ctx, user(req).sub, param(req, "id"), param(req, "lessonId")));
  app.post("/api/training/courses/:id/quiz", async (req) => {
    const b = body(z.object({ answers: z.record(z.string(), z.array(z.number().int().min(0)).max(10)), signature: photo.nullish() }), req.body);
    return training.submitQuiz(ctx, user(req).sub, param(req, "id"), b.answers, b.signature, lang(req));
  });
  /** Printable certificate (own, or any for managers). */
  app.get("/api/training/certificates/:id/html", async (req, reply) => {
    const cert = training.getCertificate(ctx, param(req, "id"));
    if (cert.employee_id !== user(req).sub && !isManager(user(req).perms)) throw forbidden("Not your certificate");
    return reply.type("text/html; charset=utf-8").send(training.certificateHtml(ctx, cert.id as string, lang(req)));
  });
  app.get("/api/training/certificates/:id/document", async (req) => {
    const cert = training.getCertificate(ctx, param(req, "id"));
    if (cert.employee_id !== user(req).sub && !isManager(user(req).perms)) throw forbidden("Not your certificate");
    return { document: cert.document ?? null, signature: cert.signature ?? null };
  });
  app.get("/api/public/training/verify/:code", { config: { public: true } }, async (req) => training.verifyCertificate(ctx, param(req, "code"), lang(req)));

  // ---------------------------------------------------------------- management
  app.get("/api/training/overview", manage, async (req) => training.trainingOverview(ctx, { locationId: query(req).location_id || undefined, lang: lang(req) }));
  app.get("/api/training/employees/:id", manage, async (req) => training.employeeRecord(ctx, param(req, "id"), lang(req)));
  app.get("/api/training/export.csv", manage, async (req, reply) =>
    reply.type("text/csv; charset=utf-8").header("content-disposition", 'attachment; filename="training-records.csv"').send(toCsv(training.evidenceRows(ctx, lang(req)))),
  );

  app.get("/api/training/settings", manage, async () => training.trainingSettings(ctx));
  app.put("/api/training/settings", manage, async (req) => {
    const b = body(
      z.object({
        autoAssign: z.boolean(), blockClockIn: z.boolean(), reminderDaysBefore: z.number().int().min(0).max(90), reminderIntervalDays: z.number().int().min(1).max(30),
        expiringDays: z.number().int().min(0).max(120), escalateToManagers: z.boolean(),
      }).partial(),
      req.body,
    );
    ctx.db.setSetting("training", { ...training.trainingSettings(ctx), ...b });
    return training.trainingSettings(ctx);
  });

  const lesson = z.object({
    id: z.string().max(40).default(""), title: text, intro: text.nullish().transform((x) => x ?? undefined), points: z.array(text).max(30).default([]),
    dos: z.array(text).max(20).optional(), donts: z.array(text).max(20).optional(), tip: text.nullish().transform((x) => x ?? undefined),
    to: z.string().max(200).regex(/^\//).nullish().transform((x) => x ?? undefined), tryIt: text.nullish().transform((x) => x ?? undefined),
  });
  const question = z.object({ id: z.string().max(40).default(""), q: text, options: z.array(text).min(2).max(8), correct: z.array(z.number().int().min(0)).min(1), explain: text.nullish().transform((x) => x ?? undefined) });
  const course = z.object({
    title: text, summary: text, area: z.enum(TRAINING_AREAS), icon: z.string().max(8).nullish(),
    profiles: z.array(z.union([z.enum(PROFILE_IDS), z.literal("*")])).min(1), countries: z.array(z.string().length(2)).max(10),
    mandatory: z.boolean(), validity_months: z.number().int().min(1).max(120).nullable(), due_days: z.number().int().min(0).max(365), pass_percent: z.number().int().min(0).max(100),
    enforcement: z.enum(ENFORCEMENTS), requires_signature: z.boolean(), minutes: z.number().int().min(0).max(600), lessons: z.array(lesson).max(40), quiz: z.array(question).max(60), active: z.boolean(),
  });

  app.get("/api/training/courses", manage, async (req) => training.courseList(ctx, lang(req)));
  app.get("/api/training/courses/:id", manage, async (req) => training.coursePreview(ctx, param(req, "id"), lang(req)));
  app.post("/api/training/courses", manage, async (req) => training.createCourse(ctx, user(req).sub, body(course.partial().required({ title: true }), req.body)));
  app.put("/api/training/courses/:id", manage, async (req) => training.updateCourse(ctx, user(req).sub, param(req, "id"), body(course.partial(), req.body)));
  app.delete("/api/training/courses/:id", manage, async (req) => training.deleteCourse(ctx, user(req).sub, param(req, "id")));

  app.post("/api/training/assign", manage, async (req) => {
    const b = body(z.object({ courseId: z.string(), employeeIds: z.array(z.string()).min(1).max(500), dueAt: z.string().nullish(), refresh: z.boolean().optional() }), req.body);
    return training.assign(ctx, user(req).sub, b);
  });
  app.post("/api/training/assignments/:id/exempt", manage, async (req) => {
    const b = body(z.object({ until: z.string().nullable(), reason: z.string().max(500).nullish() }), req.body);
    return training.exempt(ctx, user(req).sub, param(req, "id"), b.until, b.reason ?? null);
  });
  app.post("/api/training/remind", manage, async (req) => {
    const b = body(z.object({ assignmentIds: z.array(z.string()).max(1000).optional() }), req.body);
    return training.remindNow(ctx, user(req).sub, b.assignmentIds);
  });
  app.post("/api/training/records", manage, async (req) => {
    const b = body(z.object({ employeeId: z.string(), courseId: z.string(), issuedAt: z.string().min(10), issuer: z.string().max(200).nullish(), document: photo.nullish(), note: z.string().max(1000).nullish(), expiresAt: z.string().nullish() }), req.body);
    return training.recordExternal(ctx, user(req).sub, { ...b, expiresAt: b.expiresAt === undefined ? undefined : b.expiresAt ? new Date(b.expiresAt).toISOString() : null });
  });
  app.post("/api/training/certificates/:id/revoke", manage, async (req) => {
    const b = body(z.object({ reason: z.string().min(1).max(500) }), req.body);
    return training.revokeCertificate(ctx, user(req).sub, param(req, "id"), b.reason);
  });
}
