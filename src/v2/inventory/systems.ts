// Systems outside the application's own code: databases, search, caches,
// queues, storage, email and third-party APIs. A system is listed only when
// a line of code or config proves the application talks to it, and every
// proof is kept with its file and line. Nothing here is guessed from the
// stack: an SAP Commerce project without Solr code shows no Solr.
import { fileRole } from "./index";
import type { InventoryElement, SourceFile } from "./types";

export type SystemKind = "database" | "search" | "cache" | "queue" | "storage" | "email" | "external";

export interface SystemEvidence {
  file: string;
  line: number;
  snippet: string;
  /** The innermost element (class, component…) the line sits in, when there is one. */
  by?: string;
}

export interface InventorySystem {
  id: string;
  kind: SystemKind;
  name: string;
  /** Concrete products named in code or config, e.g. ["MySQL", "H2"]. */
  tech: string[];
  /** Every place found. `evidence` keeps up to two per file, so each module's use is cited. */
  count: number;
  evidence: SystemEvidence[];
}

interface Detector {
  id: string;
  kind: SystemKind;
  name: string;
  files: RegExp;
  line: RegExp;
  /** Lines that match but prove nothing (imports of an interface, comments). */
  not?: RegExp;
}

const CODE = /\.(java|kt|groovy|scala|[cm]?[jt]sx?)$/i;
const JAVA = /\.(java|kt|groovy|scala)$/i;
const JS = /\.[cm]?[jt]sx?$/i;
const CONFIG = /\.(properties|ya?ml|env\.example|conf|toml)$|(^|\/)localextensions\.xml$/i;
const JS_IMPORT = (mods: string) => new RegExp(`(?:from\\s+|require\\(\\s*|import\\(\\s*)["'](?:${mods})(?:/[^"']*)?["']`);

const DETECTORS: Detector[] = [
  // ---- databases
  { id: "sys:sap-db", kind: "database", name: "SAP Commerce database", files: JAVA, line: /(?<![\w$])(FlexibleSearchQuery|getFlexibleSearchService\s*\(|flexibleSearchService\s*\.|DefaultGenericDao|AbstractItemDao|getModelService\s*\(\s*\)\s*\.\s*(save|remove|create)|modelService\s*\.\s*(save|remove|create))/ },
  { id: "sys:sql-db", kind: "database", name: "Relational database", files: JAVA, line: /(?<![\w$])(extends\s+(Jpa|Crud|PagingAndSorting|ListCrud|ListPagingAndSorting)Repository\b|extends\s+Repository\s*<|EntityManager\b|JdbcTemplate\b|NamedParameterJdbcTemplate\b|@Entity\b|DataSource\s+\w+\s*[;=)])/, not: /^\s*import\s/ },
  { id: "sys:sql-db", kind: "database", name: "Relational database", files: CONFIG, line: /^\s*(spring\.datasource\.url|spring\.r2dbc\.url|db\.url|database\.url|DATABASE_URL)\s*[:=]|jdbc:(mysql|postgresql|h2|oracle|sqlserver|mariadb|hsqldb|db2)/i },
  { id: "sys:sql-db", kind: "database", name: "Relational database", files: JS, line: JS_IMPORT("pg|mysql2?|@prisma/client|sequelize|typeorm|knex|drizzle-orm|better-sqlite3|sqlite3|mssql|oracledb|@neondatabase/serverless|@vercel/postgres|@planetscale/database|@supabase/supabase-js") },
  { id: "sys:mongo", kind: "database", name: "MongoDB", files: JS, line: JS_IMPORT("mongodb|mongoose") },
  { id: "sys:mongo", kind: "database", name: "MongoDB", files: JAVA, line: /(?<![\w$])(MongoTemplate|MongoRepository|MongoClient)\b/, not: /^\s*import\s/ },
  // ---- search
  { id: "sys:solr", kind: "search", name: "Solr search", files: CODE, line: /(?<![\w$])(SolrClient|SolrServer|SolrQuery|SolrFacetSearch\w*|FacetSearchService|solrfacetsearch)\b|org\.apache\.solr/ },
  // Config proof is the platform switching Solr on, or a Solr URL; an extension merely requiring it proves nothing.
  { id: "sys:solr", kind: "search", name: "Solr search", files: /(^|\/)localextensions\.xml$/i, line: /<extension\s+name=["']solr(facetsearch|server)["']/i },
  { id: "sys:solr", kind: "search", name: "Solr search", files: /\.(properties|ya?ml|conf)$/i, line: /^\s*solr[\w.]*\s*[:=]\s*https?:/i },
  { id: "sys:elastic", kind: "search", name: "Elasticsearch", files: CODE, line: /(?<![\w$])(ElasticsearchClient|RestHighLevelClient|ElasticsearchOperations|ElasticsearchRepository|OpenSearchClient)\b/, not: /^\s*import\s/ },
  { id: "sys:elastic", kind: "search", name: "Elasticsearch", files: JS, line: JS_IMPORT("@elastic/elasticsearch|@opensearch-project/opensearch") },
  // ---- caches
  { id: "sys:redis", kind: "cache", name: "Redis", files: JAVA, line: /(?<![\w$])(RedisTemplate|StringRedisTemplate|Jedis(Pool)?|LettuceConnectionFactory|RedissonClient)\b/, not: /^\s*import\s/ },
  { id: "sys:redis", kind: "cache", name: "Redis", files: JS, line: JS_IMPORT("redis|ioredis|@upstash/redis|@vercel/kv") },
  { id: "sys:redis", kind: "cache", name: "Redis", files: CONFIG, line: /^\s*(spring\.(data\.)?redis\.(host|url)|REDIS_URL)\s*[:=]/i },
  // ---- queues
  { id: "sys:kafka", kind: "queue", name: "Kafka", files: JAVA, line: /(?<![\w$])(KafkaTemplate|@KafkaListener|KafkaProducer|KafkaConsumer)\b/, not: /^\s*import\s/ },
  { id: "sys:kafka", kind: "queue", name: "Kafka", files: JS, line: JS_IMPORT("kafkajs") },
  { id: "sys:rabbit", kind: "queue", name: "RabbitMQ", files: JAVA, line: /(?<![\w$])(RabbitTemplate|@RabbitListener|AmqpTemplate)\b/, not: /^\s*import\s/ },
  { id: "sys:rabbit", kind: "queue", name: "RabbitMQ", files: JS, line: JS_IMPORT("amqplib|amqp-connection-manager") },
  { id: "sys:jms", kind: "queue", name: "JMS queue", files: JAVA, line: /(?<![\w$])(JmsTemplate|@JmsListener)\b/, not: /^\s*import\s/ },
  { id: "sys:sqs", kind: "queue", name: "Amazon SQS", files: CODE, line: /(?<![\w$])(SqsClient|AmazonSQS|SQSClient)\b|@aws-sdk\/client-sqs/ },
  { id: "sys:jobs-queue", kind: "queue", name: "Job queue", files: JS, line: JS_IMPORT("bullmq|bull|bee-queue|@trigger\\.dev/sdk|inngest") },
  // ---- storage
  { id: "sys:s3", kind: "storage", name: "Object storage (S3)", files: CODE, line: /(?<![\w$])(S3Client|AmazonS3|S3AsyncClient)\b|@aws-sdk\/client-s3/ },
  { id: "sys:blob", kind: "storage", name: "Object storage", files: CODE, line: /(?<![\w$])(BlobServiceClient|StorageClient)\b|@google-cloud\/storage|@azure\/storage-blob/ },
  // ---- email
  { id: "sys:email", kind: "email", name: "Email (SMTP)", files: JAVA, line: /(?<![\w$])(JavaMailSender|MimeMessageHelper|Transport\.send|EmailService\s+\w+|emailService\s*\.\s*send|getEmailService\s*\(\s*\)\s*\.\s*send)\b/, not: /^\s*import\s/ },
  { id: "sys:email", kind: "email", name: "Email", files: JS, line: JS_IMPORT("nodemailer|@sendgrid/mail|resend|postmark|mailgun\\.js|@aws-sdk/client-ses") },
  { id: "sys:email", kind: "email", name: "Email (SMTP)", files: CONFIG, line: /^\s*(spring\.mail\.host|mail\.smtp\.server|mail\.smtp\.host|SMTP_HOST)\s*[:=]/i },
];

/** Products named in the evidence, for the system's subtitle. */
const TECH: { re: RegExp; name: string }[] = [
  { re: /jdbc:mysql|\bmysql2?\b|MySQL/i, name: "MySQL" },
  { re: /jdbc:postgresql|\bpg\b|postgres/i, name: "PostgreSQL" },
  { re: /jdbc:h2|\bh2\b/i, name: "H2" },
  { re: /jdbc:oracle|oracledb/i, name: "Oracle" },
  { re: /jdbc:sqlserver|mssql/i, name: "SQL Server" },
  { re: /jdbc:mariadb/i, name: "MariaDB" },
  { re: /jdbc:hsqldb/i, name: "HSQLDB" },
  { re: /sqlite/i, name: "SQLite" },
  { re: /prisma/i, name: "Prisma" },
  { re: /JpaRepository|EntityManager|@Entity/, name: "JPA" },
  { re: /FlexibleSearch/, name: "FlexibleSearch" },
  { re: /supabase/i, name: "Supabase" },
];

/** Absolute URLs a client in the code calls: third-party APIs. */
const HTTP_CLIENT = /(?<![\w$])(fetch|axios(\.\w+)?|ky|got|superagent|RestTemplate|restTemplate|WebClient|webClient|RestClient|restClient|HttpClient|HttpRequest|OkHttpClient|Request\.Builder|@FeignClient|URI\.create|new\s+URL)\b/;
/** Settings that list hosts (allowlists, CORS, redirects) rather than call them. */
const NOT_A_CALL_KEY = /^\s*[\w.-]*(allow|whitelist|allowlist|cors|origin|redirect|callback|csrf|login|logout|return|referer|referrer|cookie|website\.)[\w.-]*\s*[:=]/i;
const HTTP_CONFIG_KEY = /^\s*[\w.-]*(url|uri|endpoint|base-url|baseurl|host|api)[\w.-]*\s*[:=]\s*["']?https?:\/\//i;
const URL_RE = /https?:\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?::\d+)?/gi;
const NOT_A_SERVICE = /(^|\.)(localhost|example\.(com|org)|w3\.org|apache\.org|springframework\.org|schemas?\.[\w.]+|xmlns\.[\w.]+|java\.sun\.com|jcp\.org|oracle\.com|mozilla\.org|github\.com|githubusercontent\.com|npmjs\.(com|org)|reactjs\.org|react\.dev|mui\.com|tailwindcss\.com|fonts\.(googleapis|gstatic)\.com|creativecommons\.org|opensource\.org|wikipedia\.org|stackoverflow\.com|hybris\.com|sap\.com)$/i;

/** Enough to cite every module of a large repository; two per file keeps it small. */
const MAX_EVIDENCE = 400;
const PER_FILE = 2;

/** Finds the systems the code talks to. `elements` lets each proof name the class or component it sits in. */
export function detectSystems(files: SourceFile[], elements: InventoryElement[]): InventorySystem[] {
  const byFile = new Map<string, InventoryElement[]>();
  for (const el of elements) {
    if (el.kind === "method" || el.kind === "endpoint" || el.kind === "extension") continue;
    const list = byFile.get(el.file) ?? [];
    list.push(el);
    byFile.set(el.file, list);
  }
  const ownerOf = (file: string, line: number): string | undefined => {
    let best: InventoryElement | undefined;
    for (const el of byFile.get(file) ?? []) {
      if (el.line > line) continue;
      if (el.endLine !== undefined && el.endLine < line) continue;
      if (!best || el.line >= best.line) best = el;
    }
    return best?.id;
  };

  const systems = new Map<string, InventorySystem>();
  const add = (id: string, kind: SystemKind, name: string, file: string, line: number, text: string) => {
    let s = systems.get(id);
    if (!s) {
      s = { id, kind, name, tech: [], count: 0, evidence: [] };
      systems.set(id, s);
    }
    for (const t of TECH) if (t.re.test(text) && !s.tech.includes(t.name)) s.tech.push(t.name);
    if (s.evidence.some((e) => e.file === file && e.line === line)) return;
    s.count++;
    // Spread the citations over files, so a later module isn't left without proof by an earlier, busier one.
    if (s.evidence.length >= MAX_EVIDENCE || s.evidence.filter((e) => e.file === file).length >= PER_FILE) return;
    const by = ownerOf(file, line);
    s.evidence.push({ file, line, snippet: text.trim().slice(0, 200), ...(by ? { by } : {}) });
  };

  for (const f of files) {
    const role = fileRole(f.path);
    if (role === "skip" || role === "unread") continue;
    const lines = f.content.split("\n");
    const detectors = DETECTORS.filter((d) => d.files.test(f.path));
    const isCode = CODE.test(f.path);
    const isConfig = CONFIG.test(f.path);
    let inBlock = false;
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i];
      if (text.length > 2000) continue;
      // Skip comments: a system mentioned in a comment isn't one the code uses.
      const trimmed = text.trim();
      if (isCode) {
        if (inBlock) {
          if (trimmed.includes("*/")) inBlock = false;
          continue;
        }
        if (trimmed.startsWith("/*")) {
          if (!trimmed.includes("*/")) inBlock = true;
          continue;
        }
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
      } else if (/^\s*(#|!|<!--)/.test(text)) continue;
      // A Java import names a type; the line that uses it is the proof.
      if (JAVA.test(f.path) && /^\s*(import|package)\s/.test(text)) continue;
      for (const d of detectors) {
        if (d.line.test(text) && !(d.not?.test(text))) add(d.id, d.kind, d.name, f.path, i + 1, text);
      }
      // Third-party HTTP APIs: an absolute URL on a line that calls a client, or a URL setting in config.
      if ((isCode && HTTP_CLIENT.test(text)) || (isConfig && HTTP_CONFIG_KEY.test(text) && !NOT_A_CALL_KEY.test(text))) {
        for (const u of text.matchAll(URL_RE)) {
          const host = u[1].toLowerCase();
          if (NOT_A_SERVICE.test(host)) continue;
          add(`sys:http:${host}`, "external", host, f.path, i + 1, text);
        }
      }
    }
  }
  return [...systems.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}
