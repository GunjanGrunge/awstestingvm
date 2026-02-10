import dotenv from "dotenv";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import {
  DescribeImagesCommand,
  DescribeInstancesCommand,
  EC2Client,
  RunInstancesCommand,
  StartInstancesCommand,
  StopInstancesCommand,
  TerminateInstancesCommand,
  waitUntilInstanceRunning,
  waitUntilInstanceTerminated
} from "@aws-sdk/client-ec2";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const AWS_REGION = process.env.AWS_REGION || "us-east-1";
const REQUIRED_ENV = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"];

for (const envName of REQUIRED_ENV) {
  if (!process.env[envName]) {
    console.warn(`[warn] Missing ${envName}. AWS calls will fail until it is set.`);
  }
}

const ec2 = new EC2Client({ region: AWS_REGION });
const ssm = new SSMClient({ region: AWS_REGION });

const MANAGED_BY_TAG = { Key: "ManagedBy", Value: "vm-builder-webapp" };

const OS_CATALOG = {
  "amazon-linux-2023": {
    label: "Amazon Linux 2023",
    ssmParam: "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
  },
  "ubuntu-22.04": {
    label: "Ubuntu 22.04 LTS",
    ssmParam: "/aws/service/canonical/ubuntu/server/22.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
  },
  "windows-2022": {
    label: "Windows Server 2022",
    ssmParam: "/aws/service/ami-windows-latest/Windows_Server-2022-English-Full-Base"
  }
};

const RAM_OPTIONS_GB = [1, 2, 4, 8, 16];

const RAM_TO_INSTANCE_TYPE = {
  1: "t3.micro",
  2: "t3.small",
  4: "t3.medium",
  8: "t3.large",
  16: "t3.xlarge"
};

function mapInstanceType(ramGb, useFreeTier) {
  if (useFreeTier) return "t3.micro";
  return RAM_TO_INSTANCE_TYPE[ramGb] || "t3.micro";
}

async function resolveAmiId(osKey) {
  const osDef = OS_CATALOG[osKey];
  if (!osDef) {
    throw new Error("Unsupported OS selected.");
  }
  const parameterResp = await ssm.send(
    new GetParameterCommand({ Name: osDef.ssmParam })
  );
  const amiId = parameterResp.Parameter?.Value;
  if (!amiId) {
    throw new Error(`Could not resolve AMI for ${osDef.label}.`);
  }
  return amiId;
}

async function resolveRootDeviceName(imageId) {
  const imgResp = await ec2.send(
    new DescribeImagesCommand({
      ImageIds: [imageId]
    })
  );
  const image = imgResp.Images?.[0];
  return image?.RootDeviceName || null;
}

async function getInstance(instanceId) {
  const resp = await ec2.send(
    new DescribeInstancesCommand({ InstanceIds: [instanceId] })
  );
  const reservations = resp.Reservations || [];
  for (const reservation of reservations) {
    for (const instance of reservation.Instances || []) {
      if (instance.InstanceId === instanceId) {
        return instance;
      }
    }
  }
  return null;
}

function readTag(instance, key) {
  return (instance.Tags || []).find((tag) => tag.Key === key)?.Value || null;
}

function errorWithStatus(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sendError(res, error) {
  res
    .status(error.statusCode || 500)
    .json({ error: error.message || "Unexpected error." });
}

async function getManagedInstanceOrThrow(instanceId) {
  const instance = await getInstance(instanceId);
  if (!instance) {
    throw errorWithStatus(404, "Instance not found.");
  }
  if (readTag(instance, "ManagedBy") !== MANAGED_BY_TAG.Value) {
    throw errorWithStatus(
      403,
      "This instance is not managed by this app and cannot be modified here."
    );
  }
  return instance;
}

function toPublicInstance(instance) {
  return {
    instanceId: instance.InstanceId,
    state: instance.State?.Name || "unknown",
    instanceType: instance.InstanceType || null,
    publicIp: instance.PublicIpAddress || null,
    privateIp: instance.PrivateIpAddress || null,
    launchTime: instance.LaunchTime || null,
    os: readTag(instance, "VmOs"),
    freeTierRequested: readTag(instance, "FreeTierRequested")
  };
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/options", (_req, res) => {
  res.json({
    region: AWS_REGION,
    os: Object.entries(OS_CATALOG).map(([key, val]) => ({
      key,
      label: val.label
    })),
    ramGbOptions: RAM_OPTIONS_GB,
    freeTierNote:
      "Free tier handling here uses t3.micro. Actual free-tier eligibility depends on AWS account and region."
  });
});

app.get("/api/instances", async (_req, res) => {
  try {
    const resp = await ec2.send(
      new DescribeInstancesCommand({
        Filters: [
          { Name: "tag:ManagedBy", Values: [MANAGED_BY_TAG.Value] },
          {
            Name: "instance-state-name",
            Values: ["pending", "running", "stopping", "stopped"]
          }
        ]
      })
    );
    const instances = [];
    for (const reservation of resp.Reservations || []) {
      for (const instance of reservation.Instances || []) {
        instances.push(toPublicInstance(instance));
      }
    }
    instances.sort((a, b) => {
      const aTime = a.launchTime ? new Date(a.launchTime).getTime() : 0;
      const bTime = b.launchTime ? new Date(b.launchTime).getTime() : 0;
      return bTime - aTime;
    });
    res.json({ instances });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/instances/create", async (req, res) => {
  try {
    const os = String(req.body?.os || "");
    const ramGb = Number(req.body?.ramGb || 1);
    const useFreeTier = Boolean(req.body?.useFreeTier);

    if (!OS_CATALOG[os]) {
      return res.status(400).json({ error: "Invalid OS option." });
    }
    if (!RAM_OPTIONS_GB.includes(ramGb)) {
      return res.status(400).json({ error: "Invalid RAM option." });
    }

    const amiId = await resolveAmiId(os);
    const rootDeviceName = await resolveRootDeviceName(amiId);
    const instanceType = mapInstanceType(ramGb, useFreeTier);

    const runParams = {
      ImageId: amiId,
      InstanceType: instanceType,
      MinCount: 1,
      MaxCount: 1,
      TagSpecifications: [
        {
          ResourceType: "instance",
          Tags: [
            MANAGED_BY_TAG,
            { Key: "Name", Value: `vm-builder-${Date.now()}` },
            { Key: "VmOs", Value: os },
            { Key: "FreeTierRequested", Value: String(useFreeTier) }
          ]
        }
      ]
    };

    if (rootDeviceName) {
      runParams.BlockDeviceMappings = [
        {
          DeviceName: rootDeviceName,
          Ebs: {
            DeleteOnTermination: true,
            VolumeType: "gp3"
          }
        }
      ];
    }

    const runResp = await ec2.send(new RunInstancesCommand(runParams));
    const instanceId = runResp.Instances?.[0]?.InstanceId;
    if (!instanceId) {
      throw new Error("RunInstances succeeded but no instance id was returned.");
    }

    try {
      await waitUntilInstanceRunning(
        { client: ec2, maxWaitTime: 180 },
        { InstanceIds: [instanceId] }
      );
    } catch {
      // Return current status even if wait timed out.
    }

    const instance = await getInstance(instanceId);
    res.status(201).json({
      message: "Instance creation requested.",
      instance: instance ? toPublicInstance(instance) : { instanceId }
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/instances/:instanceId/start", async (req, res) => {
  try {
    const { instanceId } = req.params;
    await getManagedInstanceOrThrow(instanceId);
    await ec2.send(new StartInstancesCommand({ InstanceIds: [instanceId] }));
    const instance = await getInstance(instanceId);
    res.json({
      message: "Start requested.",
      instance: instance ? toPublicInstance(instance) : { instanceId }
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/instances/:instanceId/stop", async (req, res) => {
  try {
    const { instanceId } = req.params;
    await getManagedInstanceOrThrow(instanceId);
    await ec2.send(new StopInstancesCommand({ InstanceIds: [instanceId] }));
    const instance = await getInstance(instanceId);
    res.json({
      message: "Stop requested.",
      instance: instance ? toPublicInstance(instance) : { instanceId }
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.delete("/api/instances/:instanceId", async (req, res) => {
  try {
    const { instanceId } = req.params;
    await getManagedInstanceOrThrow(instanceId);
    await ec2.send(new TerminateInstancesCommand({ InstanceIds: [instanceId] }));
    try {
      await waitUntilInstanceTerminated(
        { client: ec2, maxWaitTime: 240 },
        { InstanceIds: [instanceId] }
      );
    } catch {
      // Termination can take time; return accepted state anyway.
    }
    res.json({
      message:
        "Terminate requested. This app only creates EC2 instances, and root EBS is set to delete on termination."
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
