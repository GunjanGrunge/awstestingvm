# AWS Virtual Machine Builder

Simple web app to create and manage EC2 instances from a browser UI.

## What it does

- Creates EC2 instance with selected OS and RAM profile.
- Supports free-tier-friendly mode (maps to `t3.micro`).
- Lists instances created by this app.
- Start/stop instance.
- Delete (terminate) instance so it does not continue running.

## Requirements

- Node.js 18+
- AWS IAM user credentials with EC2 + SSM read permissions.
- `.env` file with AWS credentials.

## Setup

1. Install dependencies:

```bash
npm install
```

2. Create `.env`:

```bash
copy .env.example .env
```

3. Update `.env` with your real values:

- `AWS_ACCESS_KEY_ID`
- `AWS_SECRET_ACCESS_KEY`
- `AWS_REGION`

4. Start server:

```bash
npm start
```

5. Open:

`http://localhost:3000`

## IAM policy scope (minimum idea)

The backend needs permissions for:

- `ec2:RunInstances`
- `ec2:DescribeInstances`
- `ec2:DescribeImages`
- `ec2:StartInstances`
- `ec2:StopInstances`
- `ec2:TerminateInstances`
- `ssm:GetParameter`

You may also need related read actions depending on your account setup.

## Notes

- Credentials stay in backend `.env` and are never sent to the browser.
- Free-tier eligibility depends on AWS account type, region, and current AWS policy.
- This app only manages instances tagged with `ManagedBy=vm-builder-webapp`.
